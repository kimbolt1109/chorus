import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { worktreePathKey } from "./threadWorkspace.js";

/**
 * Which repositories have their files put back just now. A restore takes away all that was written
 * since a turn began, so a turn that starts meanwhile has to wait, or it would lose its first work.
 */
export class FolderRestores {
  private readonly ongoing = new Map<string, Promise<unknown>>();

  constructor(private readonly git: Pick<WorkspaceGit, "repositoryRoot">) {}

  /** Runs `restore` for the repository `folder` is in, after an earlier one for the same. */
  async run(folder: string, restore: () => Promise<void>): Promise<void> {
    const repository = await this.repositoryOf(folder);
    const earlier = this.ongoing.get(repository)?.catch(() => undefined) ?? Promise.resolve();
    const restored = earlier.then(restore);
    this.ongoing.set(repository, restored);
    try {
      await restored;
    } finally {
      if (this.ongoing.get(repository) === restored) this.ongoing.delete(repository);
    }
  }

  /** Resolves once no restore is under way in the repository `folder` is in. */
  async untilDone(folder: string): Promise<void> {
    if (this.ongoing.size === 0) return;
    const repository = await this.repositoryOf(folder);
    for (;;) {
      const restore = this.ongoing.get(repository);
      if (restore === undefined) return;
      await restore.catch(() => undefined);
    }
  }

  /** The same for every folder of a repository; a folder outside one stands for itself. */
  async repositoryOf(folder: string): Promise<string> {
    return worktreePathKey(await this.git.repositoryRoot(folder).catch(() => folder));
  }
}
