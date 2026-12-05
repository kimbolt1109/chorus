import { stat } from "node:fs/promises";
import { normalize } from "node:path";

import type { GitStatus } from "@chorus/core";

import { GitError } from "./gitError.js";
import type { ToolRunner } from "./gitRunner.js";
import { parseStatus } from "./statusParser.js";

export async function isRepository(git: ToolRunner, cwd: string): Promise<boolean> {
  const info = await stat(cwd).catch(() => null);
  if (info === null || !info.isDirectory()) return false;
  const result = await git.run(["rev-parse", "--is-inside-work-tree"], { cwd, okCodes: "any" });
  return result.code === 0 && result.stdout.trim() === "true";
}

export async function repositoryRoot(git: ToolRunner, cwd: string): Promise<string> {
  const result = await git.run(["rev-parse", "--show-toplevel"], { cwd });
  return normalize(result.stdout.trim());
}

export async function headCommit(git: ToolRunner, cwd: string): Promise<string | null> {
  const result = await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
    cwd,
    okCodes: "any",
  });
  return result.code === 0 ? result.stdout.trim() : null;
}

/** Status of the working tree; `canOpenPullRequest` is supplied by the caller because it needs gh. */
export async function readStatus(
  git: ToolRunner,
  cwd: string,
  canOpenPullRequest: () => Promise<boolean>,
): Promise<GitStatus> {
  const result = await git.run(
    ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"],
    { cwd, env: { GIT_OPTIONAL_LOCKS: "0" }, okCodes: "any" },
  );
  if (result.code !== 0) {
    if (!(await isRepository(git, cwd))) return notARepository();
    throw new GitError("git status failed", { stderr: result.stderr, exitCode: result.code });
  }
  return {
    isRepo: true,
    ...parseStatus(result.stdout),
    canOpenPullRequest: await canOpenPullRequest(),
  };
}

function notARepository(): GitStatus {
  return {
    isRepo: false,
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
    canOpenPullRequest: false,
  };
}
