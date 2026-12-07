import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  ConflictError,
  NotFoundError,
  ThreadSchema,
  type Project,
  type RpcParams,
  type RpcResult,
  type Thread,
} from "@chorus/core";

import { branchNameFor } from "@/domain/git/branchNames.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { Logger } from "@/lib/logger.js";

import { emitThreadUpsert, isActiveThreadStatus } from "./threadRecovery.js";

export interface ThreadWorkspaceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  git: WorkspaceGit;
  /** Parent directory of every thread worktree, `<dataDir>/worktrees`. */
  worktreesDir: string;
  isSessionBusy: (threadId: string) => boolean;
  closeSession: (threadId: string) => Promise<void>;
  clock: () => string;
  logger: Logger;
}

/** Moves worktree threads between projects and repairs a worktree that went missing on disk. */
export class ThreadWorkspace {
  constructor(private readonly deps: ThreadWorkspaceDeps) {}

  /** Reports whether the thread's worktree directory and branch still exist. */
  async health(thread: Thread): Promise<RpcResult<"threads.worktreeHealth">> {
    const worktree = thread.worktree;
    if (worktree === null) return { status: "not_worktree", path: null, branch: null };
    if (await this.deps.git.isRepository(worktree.path)) {
      return { status: "ok", path: worktree.path, branch: worktree.branch };
    }
    const project = thread.projectId === null ? null : this.deps.store.getProject(thread.projectId);
    // The branch lives in the project checkout, so it survives the worktree directory being gone.
    const branchSurvives =
      project !== null && (await this.hasBranch(project.path, worktree.branch));
    return {
      status: branchSurvives ? "missing_dir" : "missing_branch",
      path: worktree.path,
      branch: worktree.branch,
    };
  }

  /** Recreates the worktree on its branch, or detaches the thread onto the project checkout. */
  async recover(
    thread: Thread,
    strategy: RpcParams<"threads.recoverWorktree">["strategy"],
  ): Promise<Thread> {
    const worktree = thread.worktree;
    if (worktree === null) throw new ConflictError("Thread has no worktree to recover");
    this.requireIdle(thread, "recovering the worktree");

    if (strategy === "detach_to_project") {
      await this.deps.closeSession(thread.id);
      return this.persistWorktree(thread.id, null);
    }

    const project = this.requireProject(thread);
    if (!(await this.deps.git.isRepository(project.path))) {
      throw new ConflictError("The project checkout is not a git repository");
    }

    if (await this.hasBranch(project.path, worktree.branch)) {
      // A deleted worktree directory stays registered in the project, so clear it before adding.
      if (!existsSync(worktree.path)) {
        await this.deps.git.removeWorktree(project.path, worktree.path);
      }
      await this.deps.git.createWorktree(project.path, {
        path: worktree.path,
        branch: worktree.branch,
        baseRef: worktree.baseRef,
        existingBranch: true,
      });
      return this.persistWorktree(thread.id, worktree);
    }

    const head = await this.deps.git.headCommit(project.path);
    if (head === null) {
      throw new ConflictError("Cannot recreate a worktree in a repository with no commits");
    }
    try {
      await this.deps.git.createWorktree(project.path, {
        path: worktree.path,
        branch: worktree.branch,
        baseRef: worktree.baseRef,
      });
    } catch (error) {
      // The recorded base commit can be gone (rebased away or collected): cut from HEAD instead.
      this.deps.logger.warn("recreating the worktree from the current HEAD", {
        threadId: thread.id,
        baseRef: worktree.baseRef,
        error,
      });
      await this.deps.git.createWorktree(project.path, {
        path: worktree.path,
        branch: worktree.branch,
        baseRef: head,
      });
    }
    return this.persistWorktree(thread.id, worktree);
  }

  /** Rebinds an idle thread to another project, keeping its transcript and its worktree. */
  async move(thread: Thread, params: RpcParams<"threads.move">): Promise<Thread> {
    this.requireIdle(thread, "moving this thread");
    if (thread.archived) throw new ConflictError("Cannot move an archived thread");
    if (thread.team !== null) {
      throw new ConflictError("Cannot move a thread that belongs to a team run");
    }
    const target = this.deps.store.getProject(params.targetProjectId);
    if (target === null) throw new NotFoundError("Project", params.targetProjectId);
    if (thread.projectId === target.id) {
      throw new ConflictError("Thread is already in this project");
    }

    await this.deps.closeSession(thread.id);
    const worktree =
      thread.worktree === null
        ? null
        : await this.moveWorktree(thread, target, params.keepWorktreeBranch ?? true);

    const now = this.deps.clock();
    return this.deps.unitOfWork.run((tx) => {
      const current = tx.getThread(thread.id);
      if (current === null) throw new NotFoundError("Thread", thread.id);
      const moved = ThreadSchema.parse({
        ...current,
        projectId: target.id,
        scratch: false,
        scratchDir: null,
        ...(worktree === null ? {} : { worktree }),
        // Without a worktree the thread changes cwd, so the old native session cannot carry over.
        ...(thread.worktree === null ? { nativeSessionId: null } : {}),
        updatedAt: now,
      });
      tx.putThread(moved);
      emitThreadUpsert(tx, moved);
      return moved;
    });
  }

  /** Cuts a new worktree for a thread in the project's repository. */
  async createForThread(
    project: { path: string },
    options: { threadId: string; title: string; branch?: string },
  ): Promise<NonNullable<Thread["worktree"]>> {
    if (!(await this.deps.git.isRepository(project.path))) {
      throw new ConflictError(
        "Cannot create a worktree for a project that is not a git repository",
      );
    }
    const baseRef = await this.deps.git.headCommit(project.path);
    if (baseRef === null) {
      throw new ConflictError("Cannot create a worktree in a repository with no commits");
    }
    const requested = options.branch?.trim() ?? "";
    const branch =
      requested !== ""
        ? requested
        : branchNameFor("thread", options.title || "thread", options.threadId);
    const path = joinChildPath(this.deps.worktreesDir, options.threadId);
    await this.deps.git.createWorktree(project.path, { path, branch, baseRef });
    return { path, branch, baseRef };
  }

  /** Reuses another thread's standalone worktree, as long as it lives in this project's own tree. */
  async reuse(
    project: { id: string; path: string },
    sourceId: string,
  ): Promise<NonNullable<Thread["worktree"]>> {
    const source = this.deps.store.getThread(sourceId);
    if (source === null) throw new NotFoundError("Thread", sourceId);
    const worktree = source.worktree;
    if (
      source.scratch ||
      source.projectId !== project.id ||
      source.team !== null ||
      worktree === null ||
      !isWorktreesChild(this.deps.worktreesDir, worktree.path)
    ) {
      throw new ConflictError("Choose a standalone worktree in this project");
    }
    if (!(await this.deps.git.isRepository(worktree.path))) {
      throw new ConflictError("The existing worktree is missing. Choose a new worktree instead.");
    }
    const expected = worktreePathKey(worktree.path);
    const registered = (await this.deps.git.listWorktrees(project.path)).find(
      ({ path }) => worktreePathKey(path) === expected,
    );
    if (registered?.branch == null) {
      throw new ConflictError(
        "The workspace needs a checked-out worktree branch before it can be reused",
      );
    }
    return { ...worktree, branch: registered.branch };
  }

  private async moveWorktree(
    thread: Thread,
    target: Project,
    keepWorktreeBranch: boolean,
  ): Promise<NonNullable<Thread["worktree"]>> {
    const worktree = thread.worktree;
    if (worktree === null) throw new ConflictError("Thread has no worktree to move");
    if (thread.projectId === null) throw new ConflictError("Thread does not belong to a project");
    const source = this.deps.store.getProject(thread.projectId);
    if (source === null) throw new NotFoundError("Project", thread.projectId);

    if (!(await this.deps.git.isRepository(target.path))) {
      throw new ConflictError(
        "Cannot move a worktree thread into a project that is not a git repository",
      );
    }
    const baseRef = await this.deps.git.headCommit(target.path);
    if (baseRef === null) {
      throw new ConflictError("Cannot move a worktree thread into a repository with no commits");
    }

    const status = await this.deps.git.status(worktree.path);
    if (status.files.length > 0) {
      throw new ConflictError(
        "Commit or revert uncommitted changes before moving a worktree thread",
      );
    }

    const branches = await this.deps.git.branches(target.path).catch((error: unknown) => {
      this.deps.logger.debug("could not list the target branches", {
        projectId: target.id,
        error,
      });
      return { current: null, branches: [] as string[] };
    });
    const branch =
      keepWorktreeBranch && !branches.branches.includes(worktree.branch)
        ? worktree.branch
        : freeBranchName(thread, branches.branches);

    // The old worktree is registered in the source repository, so it is removed from there; a
    // directory shared with another thread is left in place.
    if (!this.isWorktreeShared(thread.id, worktree.path)) {
      await this.deps.git.removeWorktree(source.path, worktree.path);
    }
    await this.deps.git.createWorktree(target.path, { path: worktree.path, branch, baseRef });
    return { path: worktree.path, branch, baseRef };
  }

  private isWorktreeShared(threadId: string, path: string): boolean {
    const key = worktreePathKey(path);
    return this.deps.store
      .listThreads({ includeArchived: true })
      .some(
        (other) =>
          other.id !== threadId &&
          other.worktree !== null &&
          worktreePathKey(other.worktree.path) === key,
      );
  }

  private persistWorktree(threadId: string, worktree: Thread["worktree"]): Thread {
    const now = this.deps.clock();
    return this.deps.unitOfWork.run((tx) => {
      const current = tx.getThread(threadId);
      if (current === null) throw new NotFoundError("Thread", threadId);
      const updated = ThreadSchema.parse({ ...current, worktree, updatedAt: now });
      tx.putThread(updated);
      emitThreadUpsert(tx, updated);
      return updated;
    });
  }

  private async hasBranch(repoPath: string, branch: string): Promise<boolean> {
    try {
      const { branches } = await this.deps.git.branches(repoPath);
      return branches.includes(branch);
    } catch (error) {
      this.deps.logger.debug("could not list the project branches", { repoPath, error });
      return false;
    }
  }

  private requireProject(thread: Thread): Project {
    if (thread.projectId === null) {
      throw new ConflictError("Thread has no project checkout to recover into");
    }
    const project = this.deps.store.getProject(thread.projectId);
    if (project === null) throw new NotFoundError("Project", thread.projectId);
    return project;
  }

  private requireIdle(thread: Thread, action: string): void {
    if (isActiveThreadStatus(thread.status) || this.deps.isSessionBusy(thread.id)) {
      throw new ConflictError(`Stop the running turn before ${action}`);
    }
  }
}

/** A branch name the thread can take in the target repository without clashing. */
function freeBranchName(thread: Thread, taken: readonly string[]): string {
  const base = branchNameFor("thread", thread.title.trim() || "thread", thread.id);
  if (!taken.includes(base)) return base;
  for (let attempt = 2; attempt < 100; attempt += 1) {
    const candidate = `${base}-${attempt}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return base;
}

/** Absolute comparison key: Windows paths are case-insensitive. */
export function worktreePathKey(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/** True when `path` sits directly inside the worktrees directory, so it is a standalone worktree. */
export function isWorktreesChild(worktreesDir: string, path: string): boolean {
  return worktreePathKey(dirname(path)) === worktreePathKey(worktreesDir);
}

/** The child path of `dir` for `child`, whatever separator the path uses. */
export function joinChildPath(dir: string, child: string): string {
  const separator = dir.includes("\\") ? "\\" : "/";
  const trimmed = dir.replace(/[\\/]+$/, "");
  return `${trimmed}${separator}${child}`;
}
