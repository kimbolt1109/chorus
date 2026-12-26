import type { PriorAttempt, Project, TeamRun, TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { Logger } from "@/lib/logger.js";

import { undoInterruptedCheck } from "./checkRestore.js";
import { reviewStands } from "./failedWork.js";
import { afterRestart } from "./interruptedTasks.js";
import type { TeamIntegration } from "./teamIntegration.js";
import { buildRoutingContext, type TeamPersistence } from "./teamPersistence.js";
import type { TeamRunDriver } from "./teamRunDriver.js";
import { describeError } from "./teamSessionPool.js";

/** Told to the worker that goes on from the cut-off one's work. */
const CUT_OFF = "Uriel stopped during its turn, so what it left is unfinished";

export interface TeamRecoveryDeps {
  store: Store;
  git: WorkspaceGit;
  providers: ProviderRegistryPort;
  persistence: TeamPersistence;
  integration: TeamIntegration;
  /** Saves what a cut-off worker left and readies its task for the next one. */
  startOver: (run: TeamRun, task: TeamTask, restarts: number) => Promise<PriorAttempt | undefined>;
  driverFor: (runId: string) => TeamRunDriver;
  logger: Logger;
}

/**
 * Picks up the runs that were going on when Uriel stopped. Their folders are looked after first,
 * before any agent or check runs in them, and what the owner asks of a run waits for that.
 */
export class TeamRecovery {
  private readonly underWay = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly deps: TeamRecoveryDeps) {}

  recoverAll(): void {
    for (const run of this.deps.store.listTeamRuns({ activeOnly: true })) {
      if (run.status === "planning") {
        this.deps.driverFor(run.id).startPlanning({ preserveMerged: true });
      } else if (run.status === "integrating" || run.status === "running") {
        this.begin(run);
      }
    }
  }

  /** Waits until the run is picked up; at once when it is not being recovered. */
  async settled(runId: string): Promise<void> {
    await this.underWay.get(runId);
  }

  /** Starts nothing more, and waits for the folder work that already began. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(this.underWay.values());
  }

  private begin(run: TeamRun): void {
    const recovery = this.recover(run)
      .catch((error: unknown) => this.giveUp(run, error))
      .finally(() => this.underWay.delete(run.id));
    this.underWay.set(run.id, recovery);
  }

  private async recover(run: TeamRun): Promise<void> {
    const project = this.deps.store.getProject(run.projectId);
    if (project !== null) await this.undoChecks(run, project);
    if (this.closed) return;
    if (run.status === "integrating") {
      this.deps.driverFor(run.id).startIntegration();
      return;
    }
    for (const task of this.deps.persistence.listTasks(run.id)) {
      await this.recoverTask(run, task);
      if (this.closed) return;
    }
    this.deps.driverFor(run.id).startRunning({ abortDanglingMerge: true });
  }

  private async recoverTask(run: TeamRun, task: TeamTask): Promise<void> {
    const { persistence } = this.deps;
    const { reviewersPerTask, usageCutoffPercent } = run.options;
    const routing = buildRoutingContext(this.deps.providers.listEntries(), {}, usageCutoffPercent);
    const next = afterRestart(task, {
      reviewersPerTask,
      routing,
      reviewStands: task.status === "in_review" && (await reviewStands(this.deps, task)),
    });
    if (next === null) return;
    if (next !== "start_over") {
      persistence.updateTask(run.id, task.id, () => next);
      return;
    }
    const restarts = (task.restarts ?? 0) + 1;
    // Counted before the folder work, so that even a crash in the middle of that is not for ever.
    persistence.updateTask(run.id, task.id, (current) => ({ ...current, restarts }));
    const prior = await this.deps.startOver(run, { ...task, escalation: CUT_OFF }, restarts);
    this.sayWhereWorkIs(run, task, prior?.branch);
  }

  private sayWhereWorkIs(run: TeamRun, task: TeamTask, goesOnFrom: string | undefined): void {
    const post = (text: string) =>
      this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${text}`);
    if (goesOnFrom !== undefined) {
      post(`Uriel stopped during its turn. The next worker goes on from branch ${goesOnFrom}.`);
      return;
    }
    const branches = task.workerThreadIds.flatMap(
      (id) => this.deps.store.getThread(id)?.worktree?.branch ?? [],
    );
    if (branches.length === 0) return;
    const named = [...new Set(branches)].join(", ");
    post(`Uriel stopped before it was done, so it starts again. Earlier commits stay on ${named}.`);
  }

  private giveUp(run: TeamRun, error: unknown): void {
    this.deps.logger.error("could not pick a team run up again", { runId: run.id, error });
    this.deps.persistence.updateRun(run.id, (current) => ({
      ...current,
      status: "failed",
      failure: {
        class: "provider_error",
        message: `Could not pick this run up after a restart: ${describeError(error)}`.slice(
          0,
          4096,
        ),
        retryable: true,
      },
    }));
  }

  /** The next check of a folder replaces the copy this restores from, so it comes before all else. */
  private async undoChecks(run: TeamRun, project: Project): Promise<void> {
    const { persistence, integration } = this.deps;
    for (const task of persistence.listTasks(run.id)) {
      // Only a review checks a task's folder; in any other state its files are someone's work.
      const cwd = task.status === "in_review" ? this.folderOf(task) : null;
      if (cwd === null) continue;
      const label = `Task "${task.planned.id}"`;
      await this.undoCheck(run, { cwd, scope: `team/${run.id}/${task.id}`, label });
    }
    const cwd = await integration.existingWorktree(run, project.path);
    if (cwd === null) return;
    await this.undoCheck(run, { cwd, scope: `team/${run.id}/integration`, label: "Integration" });
  }

  private async undoCheck(
    run: TeamRun,
    { cwd, scope, label }: { cwd: string; scope: string; label: string },
  ): Promise<void> {
    const post = (text: string) => this.deps.persistence.postSystem(run.id, `${label}: ${text}`);
    const onReplaced = (note: string) => post(`the check was cut off when Uriel stopped; ${note}`);
    try {
      await undoInterruptedCheck(this.deps.git, { cwd, scope, onReplaced });
    } catch (error) {
      this.deps.logger.warn("could not undo a check that was cut off", { cwd, error });
      post(
        `the check was cut off when Uriel stopped, and what it changed could not be put back (${describeError(error)}). Look at ${cwd} before you merge this run.`,
      );
    }
  }

  private folderOf(task: TeamTask): string | null {
    const thread =
      task.activeThreadId === null ? null : this.deps.store.getThread(task.activeThreadId);
    return thread?.worktree?.path ?? task.pipeline?.worktreePath ?? null;
  }
}
