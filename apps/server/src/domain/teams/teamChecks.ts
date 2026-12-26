import { join } from "node:path";

import type { BaseCheck, Project, TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { runAndRestore } from "./checkRestore.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";
import { removeWorktreeSafely } from "./teamSessionPool.js";

/** Kept on tasks and put in prompts; a check's failure is at the end of its output. */
const MAX_CHECK_TAIL_CHARS = 4_000;

export interface TeamChecksDeps {
  git: WorkspaceGit;
  persistence: Pick<TeamPersistence, "getRun" | "updateRun" | "postSystem" | "idGenerator">;
  worktreesDir: string;
  /** Omitted means nothing is checked. */
  checkRunner?: CheckCommandRunner;
  logger?: Logger;
}

/**
 * Uriel's own runs of a team run's check command: on the work of a task, and once on the commit the
 * run started from. None of them blocks anything; they are evidence.
 */
export class TeamChecks {
  private readonly logger: Logger;
  private readonly pendingBases = new Map<string, Promise<BaseCheck | null>>();

  constructor(private readonly deps: TeamChecksDeps) {
    this.logger = deps.logger ?? getLogger("teams.checks");
  }

  /** The command to run on a task's work, or null when the run has none or turned it off. */
  commandFor(run: TeamRun, project: Project): string | null {
    if (run.options.checkBeforeReview === false || this.deps.checkRunner === undefined) return null;
    const command = (run.options.checkCommand ?? project.checkCommand ?? "").trim();
    return command === "" ? null : command;
  }

  /**
   * Runs the check in `cwd`, then puts its files back so nothing it wrote is ever committed. Null
   * when it could not run or was cancelled.
   */
  async runIn(
    run: TeamRun,
    input: { cwd: string; scope: string; command: string; label: string },
    signal: AbortSignal,
  ): Promise<BaseCheck | null> {
    const { checkRunner, git, persistence } = this.deps;
    if (checkRunner === undefined) return null;
    try {
      const result = await runAndRestore(git, {
        cwd: input.cwd,
        scope: input.scope,
        work: () => checkRunner.run(input.cwd, input.command, signal),
        onReplaced: (note) => persistence.postSystem(run.id, `${input.label}: ${note}`),
        logger: this.logger,
      });
      return signal.aborted ? null : toCheck(input.command, result);
    } catch (error) {
      this.logger.warn("could not run the check", { runId: run.id, cwd: input.cwd, error });
      return null;
    }
  }

  /**
   * The check on the commit the run started from, in a folder like the ones tasks get. Taken once
   * per run and kept on it. Null when it could not be taken.
   */
  async baseline(
    run: TeamRun,
    project: Project,
    command: string,
    signal: AbortSignal,
  ): Promise<BaseCheck | null> {
    const kept = this.deps.persistence.getRun(run.id)?.baseCheck;
    if (kept?.command === command) return kept;
    let pending = this.pendingBases.get(run.id);
    if (pending === undefined) {
      pending = this.takeBaseline(run, project, command, signal).finally(() => {
        this.pendingBases.delete(run.id);
      });
      this.pendingBases.set(run.id, pending);
    }
    return pending;
  }

  private async takeBaseline(
    run: TeamRun,
    project: Project,
    command: string,
    signal: AbortSignal,
  ): Promise<BaseCheck | null> {
    const { checkRunner, git, persistence, worktreesDir } = this.deps;
    const base = run.baseRef;
    if (checkRunner === undefined || base === null) return null;
    const uid = persistence
      .idGenerator()
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8);
    const path = join(worktreesDir, `team-${run.id}`, `baseline-${uid}`);
    try {
      await git.createWorktree(project.path, {
        path,
        branch: base,
        baseRef: base,
        existingBranch: true,
      });
      try {
        const result = await checkRunner.run(path, command, signal);
        if (signal.aborted) return null;
        const baseCheck = toCheck(command, result);
        persistence.updateRun(run.id, (current) => ({ ...current, baseCheck }));
        if (!baseCheck.passed) {
          persistence.postSystem(
            run.id,
            `The check \`${command}\` also fails on the commit this run started from, run in a fresh folder with no installed dependencies. Tasks are not blamed for it, and this run scores no playbook lesson.`,
          );
        }
        return baseCheck;
      } finally {
        await removeWorktreeSafely(git, project.path, path, this.logger);
      }
    } catch (error) {
      this.logger.warn("could not run the check on the base commit", { runId: run.id, error });
      return null;
    }
  }
}

function toCheck(command: string, result: CheckRunResult): BaseCheck {
  return { command, passed: result.passed, tail: result.tail.slice(-MAX_CHECK_TAIL_CHARS) };
}
