import { ConflictError } from "@chorus/core";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const HEADS_PREFIX = "refs/heads/";
const PUSH_TIMEOUT_MS = 180_000;

/** The checked-out branch, or null when HEAD is detached. Also answers for a repository with no commit yet. */
export async function currentBranch(git: ToolRunner, cwd: string): Promise<string | null> {
  const result = await git.run(["symbolic-ref", "--quiet", "HEAD"], {
    cwd,
    okCodes: "any",
  });
  if (result.code !== 0) return null;
  const ref = result.stdout.trim();
  return ref.startsWith(HEADS_PREFIX) ? ref.slice(HEADS_PREFIX.length) : null;
}

export async function listBranches(
  git: ToolRunner,
  cwd: string,
): Promise<{ current: string | null; branches: string[] }> {
  const current = await currentBranch(git, cwd);
  const listed = await git.run(["for-each-ref", "--format=%(refname)", HEADS_PREFIX], { cwd });
  const branches = listed.stdout
    .split("\n")
    .filter((ref) => ref.startsWith(HEADS_PREFIX))
    .map((ref) => ref.slice(HEADS_PREFIX.length));
  return { current, branches };
}

/** Deletes those of `branches` whose every commit is in `into`, unless a worktree has them open. */
/** Asked in `cwd` about its HEAD. Checkpoints do not count: they are deleted after a while. */
export async function isOnBranch(git: ToolRunner, cwd: string): Promise<boolean> {
  const holders = ["for-each-ref", "--contains=HEAD", "--count=1", "--format=%(refname)"];
  const listed = await git.run([...holders, HEADS_PREFIX, "refs/remotes/", "refs/tags/"], { cwd });
  return listed.stdout.trim() !== "";
}

export async function deleteMergedBranches(
  git: ToolRunner,
  cwd: string,
  branches: readonly string[],
  into: string,
): Promise<void> {
  if (branches.length === 0) return;
  const target = into === "HEAD" ? into : `${HEADS_PREFIX}${into}`;
  const listed = await git.run(
    ["for-each-ref", `--merged=${target}`, "--format=%(refname) %(worktreepath)", HEADS_PREFIX],
    { cwd },
  );
  const merged = new Set(
    listed.stdout
      .split("\n")
      .filter((line) => line.startsWith(HEADS_PREFIX) && line.endsWith(" "))
      .map((line) => line.slice(HEADS_PREFIX.length, -1)),
  );
  const names = branches.filter((branch) => merged.has(branch));
  // `-d` looks once more: git refuses a branch that got a commit in the meantime.
  if (names.length > 0) await git.run(["branch", "-d", "--", ...names], { cwd });
}

/**
 * Pushes the current branch and nothing else, whatever `push.default` says, and only to a remote
 * branch of the same name. The upstream is reused when it is refs/heads/<branch> on its remote;
 * any other upstream (a task branch cut from origin/main tracks origin/main) is replaced by
 * origin/<branch> on this push, so the shared base branch is never moved.
 */
export async function pushCurrentBranch(git: ToolRunner, cwd: string): Promise<void> {
  const branch = await currentBranch(git, cwd);
  if (branch === null) throw new ConflictError("Cannot push a detached HEAD");
  const targetRef = `${HEADS_PREFIX}${branch}`;
  const upstream = await upstreamOf(git, cwd, branch);
  const args =
    upstream !== null && upstream.ref === targetRef
      ? ["push", "--", upstream.remote, `HEAD:${targetRef}`]
      : ["push", "--set-upstream", "origin", "--", `HEAD:${targetRef}`];
  await git.run(args, { cwd, timeoutMs: PUSH_TIMEOUT_MS });
}

/** The remote and full ref `branch` tracks; null when it tracks nothing or only a local branch. */
async function upstreamOf(
  git: ToolRunner,
  cwd: string,
  branch: string,
): Promise<{ remote: string; ref: string } | null> {
  const remote = await configValue(git, cwd, `branch.${branch}.remote`);
  const ref = await configValue(git, cwd, `branch.${branch}.merge`);
  if (remote === null || remote === "." || ref === null || !ref.startsWith(HEADS_PREFIX)) {
    return null;
  }
  return { remote, ref };
}

async function configValue(git: ToolRunner, cwd: string, key: string): Promise<string | null> {
  const result = await git.run(["config", "--get", key], { cwd, okCodes: [0, 1] });
  const value = result.stdout.trim();
  return result.code === 0 && value !== "" ? value : null;
}
