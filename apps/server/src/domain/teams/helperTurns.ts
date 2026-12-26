import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

import { ConflictError, type TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { TeamPersistence } from "./teamPersistence.js";

/** Where the commit a helper's turn started from is noted until its change is examined. */
export interface TurnStarts {
  get(runId: string): string | null;
  set(runId: string, from: string | null): void;
}

/** Turn starts noted on the run record itself. */
export function turnStartsOn(
  persistence: Pick<TeamPersistence, "getRun" | "updateRun">,
): TurnStarts {
  return {
    get: (runId) => persistence.getRun(runId)?.unexaminedFrom ?? null,
    set: (runId, from) => {
      const unexaminedFrom = from ?? undefined;
      persistence.updateRun(runId, (run) => ({ ...run, unexaminedFrom }));
    },
  };
}

export interface HelperTurnsDeps {
  git: WorkspaceGit;
  /** Kept on the run, so that a restart still knows. Omitted, it lasts as long as the process. */
  starts?: TurnStarts;
  /** The integration folder Uriel made for a run; nothing else is ever reset. */
  integrationPath: (runId: string) => string;
  /** The folder of the run's integration branch, made again if it is gone. */
  ensureFolder: (run: TeamRun, projectPath: string) => Promise<string>;
  onNotice?: (runId: string, text: string) => void;
}

/**
 * Holds the integration branch to what was examined. A resolver's or fixer's turn is noted before it
 * begins; unless its change is then examined and kept, the folder goes back to where it was, the
 * helper's own commits included.
 */
export class HelperTurns {
  private readonly starts: TurnStarts;

  constructor(private readonly deps: HelperTurnsDeps) {
    this.starts = deps.starts ?? inMemory();
  }

  /** Notes where a turn starts, and returns that commit. */
  async begin(runId: string, cwd: string): Promise<string> {
    const from = await this.deps.git.headCommit(cwd);
    if (from === null) throw new ConflictError("The integration branch has no commit");
    this.starts.set(runId, from);
    return from;
  }

  /** The change of the turn under way was examined and stays. */
  keep(runId: string): void {
    this.starts.set(runId, null);
  }

  /**
   * Throws away what a turn that was never kept left, after keeping a copy of it; nothing to do when
   * there is none. Throws when it cannot, so that nothing is built on top of it.
   */
  async discard(run: TeamRun, projectPath: string): Promise<void> {
    const from = this.starts.get(run.id);
    if (from === null || run.integrationBranch === null) return;
    const { git } = this.deps;
    const own = await comparable(this.deps.integrationPath(run.id));
    const cwd = await this.folder(run, projectPath, own);
    const changed =
      (await git.headCommit(cwd)) !== from || (await git.status(cwd)).files.length > 0;
    if (changed) {
      if ((await comparable(cwd)) !== own || git.resetWorktreeClean === undefined) {
        throw new ConflictError(
          `A change by a helper was never examined and is still in ${cwd}, which Uriel does not reset`,
        );
      }
      const name = `team/${run.id}/integration/discarded-${randomUUID().slice(0, 8)}`;
      const copy = await git.createCheckpoint(cwd, name, "left by a helper, never examined");
      await git.resetWorktreeClean(cwd, { branch: run.integrationBranch, commit: from });
      this.deps.onNotice?.(
        run.id,
        `What a resolver or fixer left without finishing was taken out again. A copy is in commit ${copy.slice(0, 12)}`,
      );
    }
    this.starts.set(run.id, null);
  }

  /** By path first: the helper may have left the folder on another branch. */
  private async folder(run: TeamRun, projectPath: string, own: string): Promise<string> {
    for (const worktree of await this.deps.git.listWorktrees(projectPath)) {
      if ((await comparable(worktree.path)) === own) return worktree.path;
    }
    return this.deps.ensureFolder(run, projectPath);
  }
}

function inMemory(): TurnStarts {
  const starts = new Map<string, string>();
  return {
    get: (runId) => starts.get(runId) ?? null,
    set: (runId, from) => {
      if (from === null) starts.delete(runId);
      else starts.set(runId, from);
    },
  };
}

/** A path written one way, links followed, so that one folder is known by one name. */
async function comparable(path: string): Promise<string> {
  const real = await realpath(path).catch(() => resolve(path));
  const slashed = resolve(real).replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}
