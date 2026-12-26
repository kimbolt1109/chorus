import { randomUUID } from "node:crypto";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

import { pathsChangedSince } from "./teamHandoffs.js";

const NAMED = 5;

/**
 * Runs `work` in `cwd`, then puts the files back as they were before it, so nothing a check writes is
 * ever committed. What the restore removes is first kept in a checkpoint of its own, because someone
 * may have edited a file while the command ran; without that copy nothing is removed.
 */
export async function runAndRestore<T>(
  git: WorkspaceGit,
  input: {
    cwd: string;
    /** Checkpoint name prefix, such as `team/<run>/<task>`. */
    scope: string;
    work: () => Promise<T>;
    /** Told what was put back and where its copy is. */
    onReplaced: (note: string) => void;
    logger: Logger;
  },
): Promise<T> {
  const { cwd, scope } = input;
  const before = `${scope}/check`;
  await git.createCheckpoint(cwd, before, "before the check");
  try {
    return await input.work();
  } finally {
    try {
      const changed = await pathsChangedSince(git, cwd, before);
      if (changed.length > 0) {
        const name = `${scope}/replaced-${randomUUID().slice(0, 8)}`;
        const copy = await git.createCheckpoint(cwd, name, "changed while the check ran");
        input.onReplaced(replacedNote(changed, copy));
      }
      await git.restoreCheckpoint(cwd, before);
      await git.deleteCheckpoints(cwd, before);
    } catch (error) {
      input.logger.warn("could not put the worktree back after the check", { cwd, error });
    }
  }
}

function replacedNote(files: readonly string[], commit: string): string {
  const named = files.slice(0, NAMED).join(", ");
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return `files changed while the check ran (${named}${more}) and were put back. A copy is in commit ${commit.slice(0, 12)}`;
}
