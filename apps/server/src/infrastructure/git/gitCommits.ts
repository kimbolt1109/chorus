import { access, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { ConflictError, ValidationError } from "@chorus/core";

import type { CommitSummary, MergeResult, UnfinishedOperation } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { headCommit, repositoryRoot } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parseStatus } from "@/infrastructure/git-parsing/statusParser.js";
import { FolderLinks, removeLinks } from "@/infrastructure/git-snapshots/folderLinks.js";
import { CHECKPOINT_REF_PREFIX } from "@/infrastructure/git-snapshots/gitRefs.js";
import { stageWorkingTree } from "@/infrastructure/git-snapshots/gitSnapshots.js";
import { filesListed } from "@/infrastructure/git-snapshots/restorePlan.js";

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
    const base = await mergeBase(git, cwd, "HEAD", candidate);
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

export async function mergeBase(
  git: ToolRunner,
  cwd: string,
  one: string,
  other: string,
): Promise<string | null> {
  if ([one, other].some((ref) => ref === "" || ref.startsWith("-"))) return null;
  const result = await git.run(["merge-base", one, other], { cwd, okCodes: "any" });
  const sha = result.stdout.trim();
  return result.code === 0 && sha !== "" ? sha : null;
}

export async function isAncestor(
  git: ToolRunner,
  cwd: string,
  commit: string,
  of: string,
): Promise<boolean> {
  const [older, newer] = [await commitNamed(git, cwd, commit), await commitNamed(git, cwd, of)];
  if (older === null || newer === null) return false;
  const args = ["merge-base", "--is-ancestor", older, newer];
  return (await git.run(args, { cwd, okCodes: [0, 1] })).code === 0;
}

export async function commitsIn(
  git: ToolRunner,
  cwd: string,
  commits: readonly string[],
  of: string,
): Promise<string[]> {
  if (commits.length === 0) return [];
  // One line for each name, and something else than an id for one that is not there.
  const names = [of, ...commits].map((name) => `${name}^{commit}\n`).join("");
  const found = await git.run(["cat-file", "--batch-check=%(objectname)"], { cwd, input: names });
  const [newest, ...ids] = found.stdout
    .split(/\r?\n/)
    .map((line) => (/^[0-9a-f]+$/.test(line) ? line : null));
  if (newest == null) return [];
  const asked = ids.flatMap((id) => (id === null ? [] : [`${id}\n`]));
  // Lists all that is in one of them and not in `of`, so what is in `of` does not show up.
  const input = `^${newest}\n${asked.join("")}`;
  const outside = new Set(
    (await git.run(["rev-list", "--stdin"], { cwd, input })).stdout.split(/\r?\n/),
  );
  return commits.filter((_, at) => {
    const id = ids[at];
    return id != null && !outside.has(id);
  });
}

async function commitNamed(git: ToolRunner, cwd: string, spec: string): Promise<string | null> {
  for (const name of [`${CHECKPOINT_REF_PREFIX}${spec}`, spec]) {
    const result = await git.run(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`],
      { cwd, okCodes: "any" },
    );
    if (result.code === 0) return result.stdout.trim();
  }
  return null;
}

export async function uncommittedPaths(git: ToolRunner, cwd: string): Promise<string[]> {
  return (await changedPaths(git, cwd)).filter((path) => !isNewRepository(path));
}

export async function nestedRepositories(git: ToolRunner, cwd: string): Promise<string[]> {
  const changed = await changedPaths(git, cwd);
  const nested = changed.filter(isNewRepository);
  const index = await git.run(["ls-files", "--stage", "-z"], { cwd });
  for (const entry of index.stdout.split("\0")) {
    if (!entry.startsWith(LINK_MODE)) continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    // A submodule has a file there: its commits are kept elsewhere and can be fetched again.
    const history = await stat(join(cwd, path, ".git")).catch(() => null);
    if (history?.isDirectory() === true || changed.includes(path)) nested.push(path);
  }
  return nested;
}

/** How the index marks an entry that only names a commit of another repository. */
const LINK_MODE = "160000 ";

async function changedPaths(git: ToolRunner, cwd: string): Promise<string[]> {
  const result = await git.run(["status", "--porcelain=v2", "--untracked-files=all", "-z"], {
    cwd,
    env: { GIT_OPTIONAL_LOCKS: "0" },
  });
  return parseStatus(result.stdout).files.map((file) => file.path);
}

/** Git shows a repository it does not know as a folder, and every other new thing file by file. */
function isNewRepository(path: string): boolean {
  return path.endsWith("/");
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

/**
 * Merges `branch` with a merge commit. Conflicts leave the merge in progress for a resolver. Files
 * that were unmerged before belong to someone else's merge, so they are never reported as ours.
 */
export async function mergeBranch(
  git: ToolRunner,
  cwd: string,
  branch: string,
  message: string,
): Promise<MergeResult> {
  if (branch === "" || branch.startsWith("-")) {
    throw new ValidationError(`"${branch}" is not a valid branch to merge`);
  }
  const before = await isMergeInProgress(git, cwd);
  const result = await git.run(
    ["merge", "--no-ff", "--no-edit", `--message=${message}`, "--", branch],
    { cwd, env: { GIT_MERGE_AUTOEDIT: "no" }, okCodes: "any" },
  );
  if (result.code === 0) return { ok: true, commit: await headOrThrow(git, cwd) };
  if (!before && (await isMergeInProgress(git, cwd))) {
    const conflicts = await conflictedPaths(git, cwd);
    if (conflicts.length > 0) return { ok: false, conflicts };
    // Merged but not committed, as when a hook says no: there is nothing for a resolver to do.
    await abortMerge(git, cwd).catch(() => undefined);
  }
  throw new GitError("git merge failed", {
    stderr: result.stderr.trim() === "" ? result.stdout : result.stderr,
    exitCode: result.code,
  });
}

export async function abortMerge(git: ToolRunner, cwd: string): Promise<void> {
  await git.run(["merge", "--abort"], { cwd });
}

/** What git leaves in its folder while an operation is half done; the first that is there wins. */
const OPERATION_MARKS: ReadonlyArray<readonly [string, UnfinishedOperation]> = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply/applying", "git am"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  // Between two commits of a longer one, when neither of the marks above is there.
  ["sequencer/todo", "cherry-pick or revert"],
  ["BISECT_LOG", "bisect"],
];

export async function unfinishedOperation(
  git: ToolRunner,
  cwd: string,
): Promise<UnfinishedOperation | null> {
  const asked = OPERATION_MARKS.flatMap(([mark]) => ["--git-path", mark]);
  const { stdout } = await git.run(["rev-parse", ...asked], { cwd });
  const paths = stdout.split(/\r?\n/);
  for (const [index, [, operation]] of OPERATION_MARKS.entries()) {
    const path = paths[index];
    if (path !== undefined && path !== "" && (await exists(resolve(cwd, path)))) return operation;
  }
  return (await conflictedPaths(git, cwd)).length > 0 ? "conflict" : null;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

export async function resetWorktreeClean(
  git: ToolRunner,
  cwd: string,
  to?: { branch: string; commit: string },
): Promise<void> {
  await takeAwayLinks(git, cwd, to?.commit ?? "HEAD");
  if (to !== undefined) await moveBack(git, cwd, to);
  else if ((await headCommit(git, cwd)) !== null) {
    await git.run(["reset", "--hard", "HEAD"], { cwd });
  }
  await git.run(["clean", "-fd"], { cwd });
}

/**
 * Takes away the junctions that stand where a file or folder of the index or of `commit` is due. Git
 * takes one for a plain folder: it would reset and clean the files behind it, which are not ours.
 */
async function takeAwayLinks(git: ToolRunner, cwd: string, commit: string): Promise<void> {
  if (commit.startsWith("-")) return;
  const root = await repositoryRoot(git, cwd);
  const listed = await Promise.all([
    git.run(["ls-files", "--stage", "-z"], { cwd: root }),
    git.run(["ls-tree", "-r", "-z", commit], { cwd: root, okCodes: "any" }),
  ]);
  const links = new FolderLinks(root);
  const found = new Set<string>();
  for (const path of new Set(listed.flatMap(({ stdout }) => filesListed(stdout)))) {
    const link = await links.above(path);
    if (link !== null) found.add(link);
    else for (const inside of await links.at(path)) found.add(inside);
  }
  await removeLinks(root, found);
}

/** The branch named is the one reset, even when the folder was left on another; gone, it is made. */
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
    const isThere = await refExists(git, cwd, `refs/heads/${branch}`);
    const target = isThere ? [branch] : ["-b", branch, commit];
    await git.run(["checkout", "--force", ...target, "--"], { cwd });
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
