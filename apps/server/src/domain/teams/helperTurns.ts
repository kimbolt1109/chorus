import { ConflictError, type TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import { keepCopy } from "./keptCopies.js";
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
  /** Whether a folder is the integration folder Uriel made for a run; nothing else is ever reset. */
  isOwnFolder: (runId: string, path: string) => boolean;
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

  /** Whether a turn has begun whose change was neither kept nor thrown away yet. */
  isUnderWay(runId: string): boolean {
    return this.starts.get(runId) !== null;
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
    const cwd = await this.folder(run, projectPath);
    const changed =
      (await git.headCommit(cwd)) !== from || (await git.status(cwd)).files.length > 0;
    if (changed) {
      if (!this.deps.isOwnFolder(run.id, cwd) || git.resetWorktreeClean === undefined) {
        throw new ConflictError(
          `A change by a helper was never examined and is still in ${cwd}, which Uriel does not reset`,
        );
      }
      const message = "left by a helper, never examined";
      const scope = `team/${run.id}/integration`;
      const copy = await keepCopy(git, cwd, scope, { why: "discarded", message });
      await git.resetWorktreeClean(cwd, { branch: run.integrationBranch, commit: from });
      this.deps.onNotice?.(
        run.id,
        `What a resolver or fixer left without finishing was taken out again. A copy is in commit ${copy.slice(0, 12)}`,
      );
    }
    this.starts.set(run.id, null);
  }

  /** By path first: the helper may have left the folder on another branch. */
  private async folder(run: TeamRun, projectPath: string): Promise<string> {
    const listed = await this.deps.git.listWorktrees(projectPath);
    const own = listed.find(
      ({ path, missing }) => missing !== true && this.deps.isOwnFolder(run.id, path),
    );
    return own?.path ?? this.deps.ensureFolder(run, projectPath);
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
