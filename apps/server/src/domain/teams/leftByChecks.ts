import { AppError } from "@chorus/core";

import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";

import { describeError } from "./teamSessionPool.js";

/** What a check changed is still in its folder. The message is for the owner. */
export class LeftByCheckError extends AppError {
  constructor(folder: string, cause: unknown) {
    const why = describeError(cause).replace(/[.\s]+$/, "");
    super("internal", `What the check changed in ${folder} could not be put back (${why})`, {
      cause,
    });
  }
}

/**
 * The folders in which a check left files that could not be put back, as on a full disk. How to put
 * them back is kept as well, with the project's own settings, of which nothing else has a copy.
 */
export class LeftByChecks {
  private readonly folders = new Map<string, () => Promise<void>>();

  note(folder: string, putBack: () => Promise<void>): void {
    this.folders.set(worktreePathKey(folder), putBack);
  }

  /**
   * Call before an agent opens in the folder or anything in it is committed, which would take what
   * the check left for somebody's work. Tries once more to put it back, and throws when it stays.
   */
  async settle(folder: string): Promise<void> {
    const key = worktreePathKey(folder);
    const putBack = this.folders.get(key);
    if (putBack === undefined) return;
    try {
      await putBack();
    } catch (error) {
      throw new LeftByCheckError(folder, error);
    }
    this.folders.delete(key);
  }
}
