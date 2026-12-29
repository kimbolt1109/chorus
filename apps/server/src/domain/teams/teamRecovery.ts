import { existsSync } from "node:fs";

import type { PriorAttempt, Project, TeamRun, TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import type { Logger } from "@/lib/logger.js";

import { isCheckCutOff, undoInterruptedCheck } from "./checkRestore.js";
import { asFailed, causeOf, DONE_TASK_STATUSES } from "./failedRuns.js";
import { reviewStands } from "./failedWork.js";
import type { FolderSettings } from "./folderSettings.js";
import { afterRestart, countRestart } from "./interruptedTasks.js";
import { removeHalfMadeFolders } from "./runFolders.js";
import { lostGitNotice, restoreFolder } from "./taskFolders.js";
import type { TeamIntegration } from "./teamIntegration.js";
import { buildRoutingContext, type KeptOnRetry, type TeamPersistence } from "./teamPersistence.js";
import type { TeamRunDriver } from "./teamRunDriver.js";
import { describeError } from "./teamSessionPool.js";
import { tryTwice, type Sleep } from "./transientRetry.js";

/** Told to the worker that goes on from the cut-off one's work. */
const CUT_OFF = "The run stopped during its turn, so what it left is unfinished";

export interface TeamRecoveryDeps {
  store: Store;
  git: WorkspaceGit;
  providers: ProviderRegistryPort;
  persistence: TeamPersistence;
  integration: TeamIntegration;
  folderSettings: FolderSettings;
  /** Turns that would begin in a folder wait while its files are put back. */
  restores: Pick<FolderRestores, "run">;
  /** Saves what a cut-off worker left and readies its task for the next one. */
  startOver: (run: TeamRun, task: TeamTask, kept: KeptOnRetry) => Promise<PriorAttempt | undefined>;
  driverFor: (runId: string) => TeamRunDriver;
  /** The wait before a failed git step is tried again; omitted means a real timer. */
  sleep?: Sleep;
  logger: Logger;
}

/**
 * Picks up the runs that were going on when Uriel stopped, and failed ones the owner resumes. Their
 * folders are looked after first, before any agent or check runs in them, and what the owner asks of
 * a run waits for that.
 */
export class TeamRecovery {
  private readonly underWay = new Map<string, Promise<void>>();
  private readonly closing = new AbortController();

  constructor(private readonly deps: TeamRecoveryDeps) {}

  recoverAll(): void {
    for (const run of this.deps.store.listTeamRuns({ activeOnly: true })) {
      try {
        this.deps.persistence.assertTasksReadable(run.id);
        if (run.status === "planning") {
          this.deps.driverFor(run.id).startPlanning({ preserveMerged: true });
        } else if (run.status === "integrating" || run.status === "running") {
          this.begin(run);
        }
      } catch (error) {
        this.deps.logger.warn("could not resume a team run", { runId: run.id, error });
      }
    }
  }

  /** Waits until the run is picked up; at once when it is not being recovered. */
  async settled(runId: string): Promise<void> {
    await this.underWay.get(runId);
  }

  /** Starts nothing more, and waits for the folder work that already began. */
  async close(): Promise<void> {
    this.closing.abort();
    await Promise.all(this.underWay.values());
  }

  /** Goes on with the plan of a run that had failed, whose status is `running` again. */
  resume(run: TeamRun): void {
    this.begin(run, async (project) => {
      for (const task of this.deps.persistence.listTasks(run.id)) {
        await this.restoreTaskFolder(run, project, task);
        // The owner asked for this, so it does not count as one more restart.
        if (task.restarts === undefined) continue;
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          restarts: undefined,
          cutOffRound: undefined,
        }));
      }
    });
  }

  private begin(run: TeamRun, prepare?: (project: Project) => Promise<void>): void {
    const recovery = this.recover(run, prepare)
      .catch((error: unknown) => {
        // Stopped, the run is picked up at the next start.
        if (!this.isClosed()) this.giveUp(run, error);
      })
      .finally(() => this.underWay.delete(run.id));
    this.underWay.set(run.id, recovery);
  }

  private isClosed(): boolean {
    return this.closing.signal.aborted;
  }

  /** One busy moment of git is not worth a run. */
  private twice<T>(run: TeamRun, step: () => Promise<T>): Promise<T> {
    return tryTwice(step, {
      sleep: this.deps.sleep,
      signal: this.closing.signal,
      onRetry: (error) =>
        this.deps.logger.warn("a git step failed; trying it once more", { runId: run.id, error }),
    });
  }

  private async recover(
    run: TeamRun,
    prepare?: (project: Project) => Promise<void>,
  ): Promise<void> {
    const project = this.deps.store.getProject(run.projectId);
    if (project !== null) await removeHalfMadeFolders(this.deps, run, project.path);
    if (project !== null) await prepare?.(project);
    if (project !== null) await this.undoChecks(run, project);
    if (this.isClosed()) return;
    if (run.status === "integrating") {
      this.deps.driverFor(run.id).startIntegration();
      return;
    }
    for (const task of this.deps.persistence.listTasks(run.id)) {
      await this.recoverTask(run, task);
      if (this.isClosed()) return;
    }
    this.deps.driverFor(run.id).startRunning({ abortDanglingMerge: true });
  }

  /** A failed run gave up its folders; the branches still hold what was committed in them. */
  private async restoreTaskFolder(run: TeamRun, project: Project, task: TeamTask): Promise<void> {
    if (DONE_TASK_STATUSES.has(task.status) || task.activeThreadId === null) return;
    const worktree = this.deps.store.getThread(task.activeThreadId)?.worktree ?? null;
    if (worktree === null) return;
    const onKept = (kept: string) =>
      this.deps.persistence.postSystem(run.id, lostGitNotice(task, kept));
    try {
      const { git, folderSettings } = this.deps;
      const putBack = () => restoreFolder(git, project.path, worktree, onKept);
      await folderSettings.noteFresh(run, async () =>
        (await this.twice(run, putBack)) ? worktree : null,
      );
    } catch (error) {
      const { path } = worktree;
      this.deps.logger.warn("could not put a task folder back", { runId: run.id, path, error });
    }
  }

  private async recoverTask(run: TeamRun, stored: TeamTask): Promise<void> {
    const { persistence } = this.deps;
    // Whoever waited for a provider is gone; the next agent finds out whether it answers.
    const task = { ...stored, outage: undefined };
    if (stored.outage !== undefined) persistence.updateTask(run.id, task.id, () => task);
    const { reviewersPerTask } = run.options;
    const routing = buildRoutingContext({
      entries: this.deps.providers.listEntries(),
      now: persistence.now(),
      options: run.options,
    });
    const next = afterRestart(task, {
      reviewersPerTask,
      routing,
      reviewStands: task.status === "in_review" && (await reviewStands(this.deps, task)),
    });
    if (next === null) return;
    if (next !== "start_over") {
      persistence.updateTask(run.id, task.id, () => next);
      if (task.parked !== undefined && next.status === "awaiting_review") {
        // Still true after the new status: its reviewers' accounts have no quota.
        const { parked } = task;
        persistence.updateTask(run.id, task.id, (current) => ({ ...current, parked }));
      }
      return;
    }
    const count = countRestart(task);
    // Counted before the folder work, so that even a crash in the middle of that is not for ever.
    persistence.updateTask(run.id, task.id, (current) => ({ ...current, ...count }));
    const cutOff = { ...task, escalation: CUT_OFF };
    // What a debate decided stands: only the worker that carried it out has to start again.
    const kept = { ...count, approach: task.approach };
    const prior = await this.deps.startOver(run, cutOff, kept);
    this.sayWhereWorkIs(run, task, prior?.branch);
  }

  private sayWhereWorkIs(run: TeamRun, task: TeamTask, goesOnFrom: string | undefined): void {
    const post = (text: string) =>
      this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${text}`);
    if (goesOnFrom !== undefined) {
      post(`The run stopped during its turn. The next worker goes on from branch ${goesOnFrom}.`);
      return;
    }
    const branches = task.workerThreadIds.flatMap(
      (id) => this.deps.store.getThread(id)?.worktree?.branch ?? [],
    );
    if (branches.length === 0) return;
    const named = [...new Set(branches)].join(", ");
    post(`The run stopped before it was done, so it starts again. Its commits stay on ${named}.`);
  }

  private giveUp(run: TeamRun, error: unknown): void {
    const { logger, persistence } = this.deps;
    logger.error("could not pick a team run up again", { runId: run.id, error });
    const reason = `Could not pick this run up again: ${describeError(error)}`;
    persistence.note(() =>
      persistence.updateRun(run.id, (current) =>
        current.status === run.status ? asFailed(current, reason, causeOf(error)) : current,
      ),
    );
  }

  /** The next check of a folder replaces the copy this restores from, so it comes before all else. */
  private async undoChecks(run: TeamRun, project: Project): Promise<void> {
    const { persistence, integration } = this.deps;
    for (const task of persistence.listTasks(run.id)) {
      // Only a review checks a task's folder; in any other state its files are someone's work.
      const cwd = task.status === "in_review" ? this.folderOf(task) : null;
      if (cwd === null) continue;
      const label = `Task "${task.planned.id}"`;
      await this.undoCheck(run, project, { cwd, scope: `team/${run.id}/${task.id}`, label });
    }
    const cwd = await this.twice(run, () => integration.existingWorktree(run, project.path));
    if (cwd === null) return;
    const scope = `team/${run.id}/integration`;
    await this.undoCheck(run, project, { cwd, scope, label: "Integration" });
  }

  private async undoCheck(
    run: TeamRun,
    project: Project,
    { cwd, scope, label }: { cwd: string; scope: string; label: string },
  ): Promise<void> {
    const { folderSettings, git, logger, persistence, restores } = this.deps;
    if (!existsSync(cwd)) return;
    if (!(await this.twice(run, () => isCheckCutOff(git, project.path, scope)))) return;
    const post = (text: string) =>
      persistence.postSystem(run.id, `${label}: the check was cut off when Uriel stopped${text}`);
    let isTold = false;
    const onReplaced = (note: string) => {
      // A second try finds only what the first one left, so the first copy is the whole one.
      if (!isTold) post(`; ${note}`);
      isTold = true;
    };
    try {
      const given = folderSettings.given(run.id, cwd);
      const input = { cwd, scope, given, onReplaced, restores };
      await this.twice(run, () => undoInterruptedCheck(git, input));
    } catch (error) {
      if (this.isClosed()) throw error;
      logger.warn("could not undo a check that was cut off", { cwd, error });
      post(
        `, and what it changed could not be put back (${describeError(error)}). Look at ${cwd} before you merge this run.`,
      );
    }
  }

  private folderOf(task: TeamTask): string | null {
    const thread =
      task.activeThreadId === null ? null : this.deps.store.getThread(task.activeThreadId);
    return thread?.worktree?.path ?? task.pipeline?.worktreePath ?? null;
  }
}
