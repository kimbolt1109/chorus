import { ConflictError } from "@chorus/core";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const HEADS_PREFIX = "refs/heads/";
const PUSH_TIMEOUT_MS = 180_000;

/** The checked-out branch, or null when HEAD is detached. Also answers for a repository with no commit yet. */
export async function currentBranch(git: ToolRunner, cwd: string): Promise<string | null> {
  const result = await git.run(["symbolic-ref", "--quiet", "--short", "HEAD"], {
    cwd,
    okCodes: "any",
  });
  return result.code === 0 ? result.stdout.trim() : null;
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

/**
 * Pushes the current branch and nothing else, whatever `push.default` says. With an upstream it
 * goes to that remote branch; the first push sets origin/<branch> as the upstream.
 */
export async function pushCurrentBranch(git: ToolRunner, cwd: string): Promise<void> {
  const branch = await currentBranch(git, cwd);
  if (branch === null) throw new ConflictError("Cannot push a detached HEAD");
  const upstream = await upstreamOf(git, cwd, branch);
  const args =
    upstream === null
      ? ["push", "--set-upstream", "origin", "--", branch]
      : ["push", "--", upstream.remote, `HEAD:${upstream.ref}`];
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
