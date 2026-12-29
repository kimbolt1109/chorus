import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ConflictError, type TeamRun } from "@chorus/core";

import type { WorkspaceGit, WorktreeInfo } from "@/domain/git/workspaceGit.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import type { Logger } from "@/lib/logger.js";

import type { FolderSettings } from "./folderSettings.js";
import { keepCopy } from "./keptCopies.js";
import { moveAside, nameFiles, removeTaskFolders } from "./taskFolders.js";

/** No task folder has this name or starts with it and a dot: a task's id holds no dot. */
const NAME = "integration";

export interface IntegrationFolderDeps {
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed" | "noteFresh">;
  /** Holds one folder per run, with the run's integration folder inside. */
  worktreesDir: string;
  /** Whether a helper is at work in the run's folder, which it may have switched for a while. */
  isTurnUnderWay: (runId: string) => boolean;
  onNotice?: (runId: string, text: string) => void;
  logger: Logger;
}

/**
 * The folder a run's branches are merged in, on the run's integration branch. Only one made here is
 * ever used, reset or removed: the owner may have the branch checked out in a folder of their own.
 */
export class IntegrationFolder {
  private readonly pending = new Map<string, Promise<string>>();

  constructor(private readonly deps: IntegrationFolderDeps) {}

  /** Where the folder is made, unless something is in the way there. */
  defaultPath(runId: string): string {
    return join(this.deps.worktreesDir, `team-${runId}`, NAME);
  }

  /** Whether `path` is where the run's integration folder is or was made. */
  isOwn(runId: string, path: string): boolean {
    const name = basename(path);
    if (name !== NAME && !name.startsWith(`${NAME}.`)) return false;
    const runFolder = dirname(this.defaultPath(runId));
    return worktreePathKey(dirname(path)) === worktreePathKey(runFolder);
  }

  /**
   * The folder, on the run's branch: made first when it is not there, and put back when it was left
   * on another. While a helper is at work in it, it is handed out as it is.
   */
  ensure(run: TeamRun, projectPath: string): Promise<string> {
    const inFlight = this.pending.get(run.id);
    if (inFlight !== undefined) return inFlight;
    const task = this.make(run, projectPath).finally(() => {
      if (this.pending.get(run.id) === task) this.pending.delete(run.id);
    });
    this.pending.set(run.id, task);
    return task;
  }

  /**
   * Makes the folder at `path` again when agent settings that are in no commit of the run lie in it,
   * or those the project put there are not as they were, and ends a merge that was begun there; null
   * when there is no need. The owner may have worked in the folder, or a restart cut a helper off.
   * `envFile` adds the project .env.
   */
  async withoutLeftSettings(
    run: TeamRun,
    projectPath: string,
    path: string,
    envFile: boolean,
  ): Promise<string | null> {
    const { git, folderSettings, onNotice } = this.deps;
    const left = await folderSettings.changed(run.id, { path, baseRef: "HEAD" }, envFile);
    if (left.length === 0) return null;
    onNotice?.(
      run.id,
      `The integration folder is made again, because agent settings that are in no commit were left in it (${nameFiles(left)}).`,
    );
    await git.abortMerge(path).catch(() => undefined);
    return this.remake(run, projectPath);
  }

  /**
   * Makes the folder again, without what git ignores in it. Whoever asks for it meanwhile gets the
   * new one.
   */
  remake(run: TeamRun, projectPath: string): Promise<string> {
    const earlier = this.pending.get(run.id)?.catch(() => undefined) ?? Promise.resolve();
    const task = earlier
      .then(() => this.remove(run, projectPath))
      .then(() => this.make(run, projectPath))
      .finally(() => {
        if (this.pending.get(run.id) === task) this.pending.delete(run.id);
      });
    this.pending.set(run.id, task);
    return task;
  }

  /** The run's folder, or null when it has none on the disk now. */
  async existing(run: TeamRun, projectPath: string): Promise<string | null> {
    const listed = await this.deps.git.listWorktrees(projectPath);
    return this.present(run, listed)?.path ?? null;
  }

  /**
   * As a task folder is removed: a copy of what was never committed in it is kept first. Also for a
   * failed run, whose next merge would otherwise take up what somebody left in the folder.
   */
  async remove(run: TeamRun, projectPath: string): Promise<void> {
    const { git, logger, onNotice } = this.deps;
    const persistence = { postSystem: (id: string, text: string) => onNotice?.(id, text) };
    try {
      const listed = await git.listWorktrees(projectPath);
      const own = listed.filter(({ path }) => this.isOwn(run.id, path)).map(({ path }) => path);
      await removeTaskFolders({ git, logger, persistence }, run.id, projectPath, own);
    } catch (error) {
      logger.warn("failed to remove integration worktree", { runId: run.id, projectPath, error });
    }
  }

  /** Throws, saying where, when a folder that is not the run's own has its branch checked out. */
  async assertBranchFree(run: TeamRun, projectPath: string): Promise<void> {
    this.refuseTaken(run, await this.deps.git.listWorktrees(projectPath));
  }

  /**
   * Puts the folder back on the run's branch when it was left on another or on none, where merges
   * would be missing from the run. What is in the folder and on no branch is copied first.
   */
  async putOnBranch(run: TeamRun, path: string): Promise<void> {
    const { git, onNotice } = this.deps;
    const { integrationBranch: branch } = run;
    const { current } = await git.branches(path);
    if (branch === null || current === branch) return;
    if (git.resetWorktreeClean === undefined) {
      throw new ConflictError(`The integration folder ${path} is not on "${branch}" any more`);
    }
    const onlyThere =
      (await git.uncommittedPaths(path)).length > 0 ||
      (current === null && !(await git.isAncestor(path, "HEAD", branch)));
    if (onlyThere) {
      const message = "left off the run's branch";
      const scope = `team/${run.id}/integration`;
      const copy = await keepCopy(git, path, scope, { why: "off-branch", message });
      onNotice?.(
        run.id,
        `The integration folder was not on ${branch} any more, so it was put back. A copy of what was only there is in commit ${copy.slice(0, 12)}`,
      );
    }
    await git.resetWorktreeClean(path, { branch, commit: `refs/heads/${branch}` });
  }

  private async make(run: TeamRun, projectPath: string): Promise<string> {
    const { git, folderSettings, isTurnUnderWay } = this.deps;
    const { baseRef, integrationBranch: branch } = run;
    if (baseRef === null || branch === null) {
      throw new ConflictError(`Team run "${run.id}" has no baseRef or integrationBranch`);
    }
    const wasUnderWay = isTurnUnderWay(run.id);
    const listed = await git.listWorktrees(projectPath);
    const own = this.present(run, listed);
    if (own !== undefined && (own.branch === branch || wasUnderWay || isTurnUnderWay(run.id))) {
      return own.path;
    }
    this.refuseTaken(run, listed);
    if (own !== undefined) {
      await this.putOnBranch(run, own.path);
      return own.path;
    }
    const gone = listed.find((entry) => entry.branch === branch || this.isOwn(run.id, entry.path));
    // Git gives out neither the path nor the branch of a folder it still has on its list.
    if (gone !== undefined) {
      if (this.isOwn(run.id, gone.path) && !gone.halfMade) await this.keepBeside(run, gone.path);
      await git.removeWorktree(projectPath, gone.path);
    }
    const path = await this.freePath(run.id);
    // A resumed run has its branch, with all that was merged, but no folder any more.
    const made = await git.isAncestor(projectPath, baseRef, branch);
    await folderSettings.noteFresh(run, async () => {
      await git.createWorktree(
        projectPath,
        made ? { path, branch, baseRef: branch, existingBranch: true } : { path, branch, baseRef },
      );
      return { path, baseRef: "HEAD" };
    });
    return path;
  }

  /** Git refuses to forget a folder that is there without its `.git`, and no copy can be made of it. */
  private async keepBeside(run: TeamRun, path: string): Promise<void> {
    const kept = await moveAside(path);
    if (kept === null) return;
    this.deps.onNotice?.(
      run.id,
      `The integration folder had lost its .git file, so it was made again. What was in it is now in ${kept}`,
    );
  }

  private present(run: TeamRun, listed: readonly WorktreeInfo[]): WorktreeInfo | undefined {
    const own = listed.filter(
      ({ path, missing, halfMade }) => !missing && !halfMade && this.isOwn(run.id, path),
    );
    return own.find((entry) => entry.branch === run.integrationBranch) ?? own[0];
  }

  private refuseTaken(run: TeamRun, listed: readonly WorktreeInfo[]): void {
    const { integrationBranch: branch } = run;
    const taken = listed.find(
      (entry) =>
        branch !== null &&
        entry.branch === branch &&
        entry.missing !== true &&
        !this.isOwn(run.id, entry.path),
    );
    if (taken === undefined) return;
    throw new ConflictError(
      `Branch "${branch}" is checked out in ${taken.path}. Switch that folder to another branch, then try again.`,
    );
  }

  /** What git could not delete of an earlier folder, such as a file in use, is left where it is. */
  private async freePath(runId: string): Promise<string> {
    const path = this.defaultPath(runId);
    const left = await readdir(path).catch(() => []);
    return left.length === 0 ? path : `${path}.${randomUUID().slice(0, 8)}`;
  }
}
