import { ConflictError, type Project, type TeamRun, type TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";

import { keepCopy } from "./keptCopies.js";
import { keepLeftFiles, lostGitNotice, moveAside } from "./taskFolders.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { TeamSessionPool } from "./teamSessionPool.js";

export interface StageWorktree {
  path: string;
  branch: string;
  baseRef: string;
}

export interface StageFolderDeps {
  git: WorkspaceGit;
  persistence: Pick<TeamPersistence, "postSystem" | "updateTask">;
  pool: Pick<TeamSessionPool, "createWorkerWorktree" | "removeWorktreeSafely">;
}

/** The one folder that all stages of a pipeline task work in, one after another. */
export class StageFolder {
  constructor(private readonly deps: StageFolderDeps) {}

  /**
   * Reuses the stage worktree from the task's own progress (resetting dirty leftovers from an
   * aborted attempt), reattaches it to the task branch when only the directory is gone, and
   * otherwise creates both for the first stage. The reset is destructive, so it only runs on a
   * directory git lists as a worktree of this project; any other directory (even one inside some
   * other work tree) is treated as missing and never touched.
   */
  async resolve(
    run: TeamRun,
    project: Project,
    task: TeamTask,
  ): Promise<{ worktree: StageWorktree; created: boolean }> {
    const { git, pool } = this.deps;
    const baseRef = task.pipeline?.baseRef ?? run.baseRef ?? "HEAD";
    const existingPath = task.pipeline?.worktreePath ?? null;
    if (
      existingPath !== null &&
      task.branch !== null &&
      (await git.isRepository(existingPath)) &&
      (await this.isListed(project.path, existingPath))
    ) {
      const worktree = { path: existingPath, branch: task.branch, baseRef };
      await this.clearLeftovers(run, task, existingPath);
      if (await this.isBackOnBranch(worktree)) return { worktree, created: false };
    }
    if (task.branch !== null) {
      const { branches } = await git.branches(project.path);
      if (branches.includes(task.branch)) {
        await this.freeBranch(run, project.path, task, task.branch);
        const worktree = await pool.createWorkerWorktree(run, project, task, "pipe", "", {
          existingBranch: task.branch,
        });
        return { worktree, created: true };
      }
      if ((task.pipeline?.completedStages.length ?? 0) > 0) {
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          freshRetry: true,
        }));
        throw new ConflictError(
          `the task's branch ${task.branch} is gone, and with it the work of the stages before. Retry the task to start it over`,
        );
      }
    }
    const worktree = await pool.createWorkerWorktree(run, project, task, "pipe", "");
    return { worktree, created: true };
  }

  /**
   * Call when a stage has ended and its work is committed. An agent may have made a branch of its
   * own, left every branch or renamed the task's; the next stage and the merge look on the task's,
   * so that one is moved to the work and the folder put back on it. Throws, saying where the work
   * is, when it does not go on from `startedAt`, the commit the stage began with.
   */
  async putOnBranch(worktree: StageWorktree, startedAt: string | null): Promise<void> {
    const { git } = this.deps;
    const { path, branch } = worktree;
    const { current, branches } = await git.branches(path);
    if (current === branch) return;
    const head = await git.headCommit(path);
    const goesOn =
      startedAt !== null &&
      head !== null &&
      (await git.isAncestor(path, startedAt, "HEAD")) &&
      (!branches.includes(branch) || (await git.isAncestor(path, branch, "HEAD")));
    const isWhole =
      (await git.unfinishedOperation(path)) === null &&
      (await git.uncommittedPaths(path)).length === 0;
    if (head === null || !goesOn || !isWhole || git.resetWorktreeClean === undefined) {
      const where = current === null ? `commit ${head?.slice(0, 12)}, on no branch` : current;
      throw new ConflictError(
        `it left its work on ${where}, in ${path}, and not on the task's branch ${branch}, which the next stages and the merge take. Put it there, then retry the task`,
      );
    }
    await git.resetWorktreeClean(path, { branch, commit: head });
  }

  /** A stage that was cut off may have left the task's branch as one that ended may. */
  private async isBackOnBranch(worktree: StageWorktree): Promise<boolean> {
    try {
      await this.putOnBranch(worktree, worktree.baseRef);
      return true;
    } catch (error) {
      if (error instanceof ConflictError) return false;
      throw error;
    }
  }

  /** The stage starts from the last commit; what a cut-off or failed one left is kept in a copy. */
  private async clearLeftovers(run: TeamRun, task: TeamTask, cwd: string): Promise<void> {
    const { git, persistence } = this.deps;
    const kept = await keepLeftFiles(git, cwd, `team/${run.id}/${task.id}`);
    if (kept !== null) {
      persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": the stage starts again from the last commit; ${kept}`,
      );
    }
    await git.resetWorktreeClean?.(cwd);
  }

  private async isListed(projectPath: string, worktreePath: string): Promise<boolean> {
    const listed = await this.deps.git.listWorktrees(projectPath).catch(() => []);
    const key = worktreePathKey(worktreePath);
    return listed.some((info) => info.missing !== true && worktreePathKey(info.path) === key);
  }

  /** Git gives a branch to one folder only, so the task's old one goes, or else its record. */
  private async freeBranch(
    run: TeamRun,
    projectPath: string,
    task: TeamTask,
    branch: string,
  ): Promise<void> {
    const { git, pool, persistence } = this.deps;
    const recorded = task.pipeline?.worktreePath ?? null;
    const ownKey = recorded === null ? null : worktreePathKey(recorded);
    for (const info of await git.listWorktrees(projectPath).catch(() => [])) {
      const isOwn = worktreePathKey(info.path) === ownKey;
      if (isOwn && info.missing === true) {
        const kept = await moveAside(info.path);
        if (kept !== null) persistence.postSystem(run.id, lostGitNotice(task, kept));
        await git.removeWorktree(projectPath, info.path);
      } else if (isOwn || (info.branch === branch && !(await git.isRepository(info.path)))) {
        if (isOwn && info.branch !== branch) await this.sayWhereWorkStays(run, task, info, branch);
        await pool.removeWorktreeSafely(projectPath, info.path);
      }
    }
  }

  /** The folder is about to go while it is not on the task's branch. */
  private async sayWhereWorkStays(
    run: TeamRun,
    task: TeamTask,
    left: { path: string; branch: string | null },
    branch: string,
  ): Promise<void> {
    const { git, persistence } = this.deps;
    if (await git.isAncestor(left.path, "HEAD", branch)) return;
    let where = left.branch;
    if (where === null) {
      const scope = `team/${run.id}/${task.id}`;
      const message = "left off the task's branch";
      const copy = await keepCopy(git, left.path, scope, { why: "off-branch", message });
      where = `commit ${copy.slice(0, 12)}`;
    }
    persistence.postSystem(
      run.id,
      `Task "${task.planned.id}": its folder was not on ${branch} any more, so it goes on in a new folder. What was committed in the old one stays on ${where}`,
    );
  }
}
