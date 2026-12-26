import { ConflictError, ValidationError } from "@chorus/core";

import type { CommitSummary, MergeResult } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { headCommit } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { stageWorkingTree } from "@/infrastructure/git-snapshots/gitSnapshots.js";

/** `\x1f` cannot appear in a subject or an author name, so it separates the log fields. */
const LOG_FIELDS = "%H%x1f%h%x1f%s%x1f%an%x1f%aI";
const BASE_BRANCHES = ["main", "master"];

/** Newest first; an empty repository (or any failure) lists nothing. */
export async function listCommits(
  git: ToolRunner,
  cwd: string,
  limit: number,
): Promise<CommitSummary[]> {
  const result = await git.run(["log", "-n", String(limit), `--format=${LOG_FIELDS}`], {
    cwd,
    okCodes: "any",
  });
  if (result.code !== 0) return [];
  const commits: CommitSummary[] = [];
  for (const line of result.stdout.split("\n")) {
    if (line === "") continue;
    const [sha, shortSha, subject, author, at] = line.split("\x1f");
    if (
      sha === undefined ||
      shortSha === undefined ||
      subject === undefined ||
      author === undefined ||
      at === undefined
    ) {
      continue;
    }
    commits.push({ sha, shortSha, subject, author, at });
  }
  return commits;
}

/** The commit `changes` are measured from: the merge base with the branch it diverged from. */
export async function baseBranchRef(git: ToolRunner, cwd: string): Promise<string | null> {
  if ((await headCommit(git, cwd)) === null) return null;
  for (const candidate of await baseCandidates(git, cwd)) {
    const base = await mergeBase(git, cwd, candidate);
    if (base !== null) return base;
  }
  return null;
}

async function baseCandidates(git: ToolRunner, cwd: string): Promise<string[]> {
  const candidates: string[] = [];
  const upstream = await git.run(
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    { cwd, okCodes: "any" },
  );
  const upstreamRef = upstream.code === 0 ? upstream.stdout.trim() : "";
  if (upstreamRef !== "") candidates.push(upstreamRef);

  const originHead = await git.run(
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    { cwd, okCodes: "any" },
  );
  const originHeadRef = originHead.code === 0 ? originHead.stdout.trim() : "";
  if (originHeadRef !== "") candidates.push(originHeadRef);

  for (const name of BASE_BRANCHES) {
    if (await refExists(git, cwd, `refs/heads/${name}`)) candidates.push(name);
    else if (await refExists(git, cwd, `refs/remotes/origin/${name}`)) {
      candidates.push(`origin/${name}`);
    }
  }
  return candidates;
}

async function refExists(git: ToolRunner, cwd: string, ref: string): Promise<boolean> {
  const result = await git.run(["show-ref", "--verify", "--quiet", ref], { cwd, okCodes: "any" });
  return result.code === 0;
}

async function mergeBase(git: ToolRunner, cwd: string, ref: string): Promise<string | null> {
  if (ref === "" || ref.startsWith("-")) return null;
  const result = await git.run(["merge-base", "HEAD", ref], { cwd, okCodes: "any" });
  const sha = result.stdout.trim();
  return result.code === 0 && sha !== "" ? sha : null;
}

/**
 * Stages everything the snapshot and diff show and commits it; a nested repository is left out, so
 * the commit holds what the reviewed diff held. A merge in progress is concluded even when it adds
 * no changes.
 */
export async function commitAll(git: ToolRunner, cwd: string, message: string): Promise<string> {
  await stageWorkingTree(git, cwd);
  if (!(await isMergeInProgress(git, cwd))) {
    const staged = await git.run(["diff", "--cached", "--quiet"], { cwd, okCodes: [0, 1] });
    if (staged.code === 0) throw new ConflictError("There is nothing to commit");
  }
  await git.run(["commit", `--message=${message}`], { cwd });
  return headOrThrow(git, cwd);
}

/** Merges `branch` with a merge commit. Conflicts leave the merge in progress for a resolver. */
export async function mergeBranch(
  git: ToolRunner,
  cwd: string,
  branch: string,
  message: string,
): Promise<MergeResult> {
  if (branch === "" || branch.startsWith("-")) {
    throw new ValidationError(`"${branch}" is not a valid branch to merge`);
  }
  const result = await git.run(
    ["merge", "--no-ff", "--no-edit", `--message=${message}`, "--", branch],
    { cwd, env: { GIT_MERGE_AUTOEDIT: "no" }, okCodes: "any" },
  );
  if (result.code === 0) return { ok: true, commit: await headOrThrow(git, cwd) };
  const conflicts = await conflictedPaths(git, cwd);
  if (conflicts.length > 0) return { ok: false, conflicts };
  throw new GitError("git merge failed", {
    stderr: result.stderr.trim() === "" ? result.stdout : result.stderr,
    exitCode: result.code,
  });
}

export async function abortMerge(git: ToolRunner, cwd: string): Promise<void> {
  await git.run(["merge", "--abort"], { cwd });
}

export async function resetWorktreeClean(
  git: ToolRunner,
  cwd: string,
  to?: { branch: string; commit: string },
): Promise<void> {
  if (to !== undefined) await moveBack(git, cwd, to);
  else if ((await headCommit(git, cwd)) !== null) {
    await git.run(["reset", "--hard", "HEAD"], { cwd });
  }
  await git.run(["clean", "-fd"], { cwd });
}

/** The branch named is the one reset, even when the folder was left on another. */
async function moveBack(
  git: ToolRunner,
  cwd: string,
  { branch, commit }: { branch: string; commit: string },
): Promise<void> {
  if (branch.startsWith("-") || commit.startsWith("-")) {
    throw new ValidationError(`Cannot put "${branch}" back on "${commit}"`);
  }
  const head = await git.run(["symbolic-ref", "--quiet", "HEAD"], { cwd, okCodes: "any" });
  if (head.stdout.trim() !== `refs/heads/${branch}`) {
    await git.run(["checkout", "--force", branch, "--"], { cwd });
  }
  await git.run(["reset", "--hard", commit, "--"], { cwd });
}

async function isMergeInProgress(git: ToolRunner, cwd: string): Promise<boolean> {
  const result = await git.run(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
    cwd,
    okCodes: "any",
  });
  return result.code === 0;
}

async function conflictedPaths(git: ToolRunner, cwd: string): Promise<string[]> {
  const result = await git.run(["diff", "--name-only", "--diff-filter=U", "-z"], { cwd });
  return result.stdout.split("\0").filter((path) => path !== "");
}

async function headOrThrow(git: ToolRunner, cwd: string): Promise<string> {
  const head = await headCommit(git, cwd);
  if (head === null) throw new GitError("The repository has no commit after committing");
  return head;
}
