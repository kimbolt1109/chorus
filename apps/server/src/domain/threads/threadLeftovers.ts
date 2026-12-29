import { existsSync } from "node:fs";
import { sep } from "node:path";

import { ConflictError, type Project, type RpcResult, type Thread } from "@chorus/core";

import type { AttachmentUsesPort } from "@/domain/attachments/attachmentUses.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { Logger } from "@/lib/logger.js";

import { DeletedWorktrees } from "./deletedWorktrees.js";
import { listAllRunsAscending } from "./threadRecovery.js";
import { isWorktreesChild, worktreePathKey } from "./threadWorkspace.js";

type KeptWorktree = NonNullable<RpcResult<"threads.delete">["keptWorktree"]>;

export interface ThreadLeftoversDeps {
  store: Store;
  git: WorkspaceGit;
  /** Parent directory of every thread worktree, `<dataDir>/worktrees`. */
  worktreesDir: string;
  attachments?: Pick<AttachmentUsesPort, "beforeDelete">;
  logger: Logger;
}

/** Removes what a deleted thread would leave behind outside the database. */
export class ThreadLeftovers {
  private readonly deleted: DeletedWorktrees;

  constructor(private readonly deps: ThreadLeftoversDeps) {
    this.deleted = new DeletedWorktrees(deps.worktreesDir, deps.logger);
  }

  /** Call at startup: goes on with the files of removed worktrees that the last server left. */
  resume(): void {
    void this.deleted.deleteLeftBehind();
  }

  /**
   * Call before the thread is deleted, and the result once it is gone. That deletes the uploads only
   * it used, its checkpoints and its worktree, and answers the worktree that had to be kept, if any.
   * The files of a removed worktree are then still being deleted. The branch stays: it holds the
   * thread's commits.
   */
  beforeDelete(thread: Thread): () => Promise<{ keptWorktree?: KeptWorktree }> {
    const deleteAttachments = this.deps.attachments?.beforeDelete([thread.id]);
    const runs = listAllRunsAscending(this.deps.store, thread.id);
    // The checkpoint of a turn that is just starting may be in the repository before its run names it.
    const checkpoints = runs.some((run) => run.checkpointRef !== null)
      ? runs.filter((run) => run.checkpointRef !== null || run.endedAt === null)
      : [];
    const names = checkpoints.map((run) => `${thread.id}/${run.id}`);
    return async () => {
      deleteAttachments?.();
      await this.deleteCheckpoints(thread, names);
      const keptWorktree = await this.removeWorktree(thread);
      return keptWorktree === null ? {} : { keptWorktree };
    };
  }

  /**
   * Always looks in the thread's own folder, and in other projects only while some of `names` are
   * left. The copies made before a revert are deleted wherever one of those was.
   */
  private async deleteCheckpoints(thread: Thread, names: readonly string[]): Promise<void> {
    const projects = this.deps.store.listProjects();
    const own = projects.filter(({ id }) => id === thread.projectId).map(({ path }) => path);
    if (thread.scratchDir !== null) own.unshift(thread.scratchDir);
    // A thread that was moved left its earlier checkpoints in the project it came from.
    const others = projects.filter(({ id }) => id !== thread.projectId).map(({ path }) => path);
    const left = new Set(names);
    for (const [index, folder] of [...own, ...others].entries()) {
      if (left.size === 0 && index >= own.length) return;
      try {
        if (!(await this.deps.git.isRepository(folder))) continue;
        const deleted = await this.deps.git.deleteCheckpoints(folder, thread.id);
        for (const name of deleted) left.delete(name);
      } catch (error) {
        this.deps.logger.warn("could not delete the checkpoints of a deleted thread", {
          threadId: thread.id,
          folder,
          error,
        });
      }
    }
  }

  private async removeWorktree(thread: Thread): Promise<KeptWorktree | null> {
    const { store, git, worktreesDir, logger } = this.deps;
    const { worktree } = thread;
    const project = thread.projectId === null ? null : store.getProject(thread.projectId);
    if (
      worktree === null ||
      project === null ||
      !isWorktreesChild(worktreesDir, worktree.path) ||
      !existsSync(worktree.path) ||
      this.isUsedByAnother(worktree.path)
    ) {
      return null;
    }
    const kept = (reason: string): KeptWorktree => ({ path: worktree.path, reason });
    try {
      const key = worktreePathKey(worktree.path);
      const known = (await git.listWorktrees(project.path)).find(
        ({ path }) => worktreePathKey(path) === key,
      );
      if (known === undefined) return kept("Git no longer knows it as a worktree of this project.");
      if (known.branch === null) return kept("It is on no branch, so its commits could be lost.");
      if ((await git.diffStat(worktree.path, "HEAD", "worktree")).files > 0) {
        return kept("It has changes that are not committed.");
      }
      // Once more: a thread can have been opened in it while git was looking.
      if (this.isUsedByAnother(worktree.path)) return null;
      const opened = this.projectIn(worktree.path);
      if (opened !== undefined) return kept(`The project "${opened.name}" uses it.`);
      const aside = this.deleted.freePath();
      await git.setAsideCleanWorktree(project.path, worktree.path, aside);
      void this.deleted.deleteFiles(aside);
      return null;
    } catch (error) {
      logger.warn("could not remove the worktree of a deleted thread", {
        threadId: thread.id,
        path: worktree.path,
        error,
      });
      if (!existsSync(worktree.path)) return null;
      return kept(error instanceof ConflictError ? error.message : "Git could not remove it.");
    }
  }

  private isUsedByAnother(path: string): boolean {
    const key = worktreePathKey(path);
    return this.deps.store
      .listThreads({ includeArchived: true })
      .some((thread) => thread.worktree !== null && worktreePathKey(thread.worktree.path) === key);
  }

  /** Any folder can be a project, and starting `uriel` in one makes it one. */
  private projectIn(path: string): Project | undefined {
    const key = worktreePathKey(path);
    return this.deps.store.listProjects().find((project) => {
      const other = worktreePathKey(project.path);
      return other === key || other.startsWith(`${key}${sep}`);
    });
  }
}
