import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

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

/**
 * One folder at a time: a single recursive `rm` hands every file to Node's few file threads at once,
 * and all other file access of the server then waits for seconds. A link is deleted, not followed.
 */
async function deleteFolder(path: string): Promise<void> {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await deleteFolder(join(path, entry.name));
  }
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
