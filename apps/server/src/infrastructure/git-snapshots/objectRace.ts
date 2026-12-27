import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { RunOptions, RunResult, ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

/** Three were enough for eight snapshots of 150 new files at once; one was not for five of 60. */
const RETRIES = 4;

/**
 * Runs a git command that stores objects. On Windows one that stores the same object as another git
 * at the same moment is refused, and fails as a whole. What it did store stays, and the other git
 * has stored the rest, so it soon gets through.
 */
export async function runStoringObjects(
  git: ToolRunner,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> {
  for (let left = RETRIES; ; left -= 1) {
    try {
      return await git.run(args, options);
    } catch (error) {
      if (left === 0 || !isObjectRace(error)) throw error;
    }
  }
}

function isObjectRace(error: unknown): boolean {
  return (
    error instanceof GitError &&
    /unable to write file .*objects[\\/].*: Permission denied/.test(error.stderr)
  );
}
