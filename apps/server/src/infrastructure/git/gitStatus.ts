import type { GitStatus } from "@chorus/core";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { isRepository } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parseStatus } from "@/infrastructure/git-parsing/statusParser.js";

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
