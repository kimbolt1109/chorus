import { ConflictError } from "@chorus/core";

import type { ToolRunner } from "./gitRunner.js";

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

/** Pushes the current branch; the first push sets origin/<branch> as its upstream. */
export async function pushCurrentBranch(git: ToolRunner, cwd: string): Promise<void> {
  const branch = await currentBranch(git, cwd);
  if (branch === null) throw new ConflictError("Cannot push a detached HEAD");
  const upstream = await git.run(["rev-parse", "--abbrev-ref", `${branch}@{upstream}`], {
    cwd,
    okCodes: "any",
  });
  const args = upstream.code === 0 ? ["push"] : ["push", "--set-upstream", "origin", "--", branch];
  await git.run(args, { cwd, timeoutMs: PUSH_TIMEOUT_MS });
}
