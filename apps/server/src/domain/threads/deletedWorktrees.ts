import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { deleteFolder } from "@/lib/deleteFolder.js";
import type { Logger } from "@/lib/logger.js";

/**
 * Where the worktrees of deleted threads wait until their files are deleted. With installed
 * dependencies that takes minutes, longer than a client waits for an answer.
 */
export class DeletedWorktrees {
  private readonly folder: string;
  private work: Promise<void> = Promise.resolve();

  constructor(
    worktreesDir: string,
    private readonly logger: Logger,
  ) {
    this.folder = join(worktreesDir, ".deleted");
  }

  /** Where the next worktree can be moved to. */
  freePath(): string {
    return join(this.folder, randomUUID());
  }

  /** Deletes the files at `path` after those of earlier calls. Never rejects; a failure is logged. */
  deleteFiles(path: string): Promise<void> {
    this.work = this.work.then(async () => {
      try {
        await deleteFolder(path);
      } catch (error) {
        this.logger.warn("could not delete the files of a removed worktree", { path, error });
      }
    });
    return this.work;
  }

  /** Call at startup: deletes what an earlier server had not finished deleting. */
  async deleteLeftBehind(): Promise<void> {
    const names = await readdir(this.folder).catch(() => []);
    await Promise.all(names.map((name) => this.deleteFiles(join(this.folder, name))));
  }
}
