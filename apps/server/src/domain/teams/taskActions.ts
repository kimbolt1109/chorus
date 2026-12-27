import {
  ConflictError,
  NotFoundError,
  startingMode,
  ValidationError,
  type PriorAttempt,
  type RpcParams,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { Logger } from "@/lib/logger.js";

import { canResumeReview, keepFailedWork } from "./failedWork.js";
import type { TaskClaims } from "./taskClaims.js";
import { cleanupThreadWorktrees } from "./taskFolders.js";
import { canKeepPipelineStages, type TeamPersistence } from "./teamPersistence.js";
import type { TeamRunDriver } from "./teamRunDriver.js";

export interface TaskActionsDeps {
  store: Store;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  persistence: TeamPersistence;
  claims: TaskClaims;
  /** The run's driver when it has one; the task's threads are then closed through it. */
  driverOf: (runId: string) => TeamRunDriver | undefined;
  startRunning: (runId: string) => void;
  /** Has these threads stop waiting for a provider that does not answer. */
  stopWaiting: (threadIds: readonly string[]) => void;
  /** Throws while the run is being finished or cancelled. */
  assertRunUnlocked: (runId: string) => void;
  logger: Logger;
}

export const TERMINAL_RUN_STATUSES: ReadonlySet<TeamRun["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
]);
const ASSIGNABLE_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "pending",
  "ready",
  "escalated",
  "failed",
]);
const IN_FLIGHT_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "running",
  "judging",
  "in_review",
  "merging",
]);

/** How long an agent may take to put its task down: it saves what is in the folder first. */
const PUT_DOWN_MS = 10_000;

/** What the owner can do to one task of a run: give it to someone, try it again, or skip it. */
export class TaskActions {
  constructor(private readonly deps: TaskActionsDeps) {}

  async assign(params: RpcParams<"teams.assign">): Promise<{ ok: true }> {
    const { persistence, providers, claims } = this.deps;
    this.deps.assertRunUnlocked(params.runId);
    const run = persistence.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new ConflictError(`Team run "${run.id}" is already ${run.status}`);
    }
    const task = await this.withoutOutage(run.id, params.taskId);
    if (params.assignee !== null) {
      const provider = providers.getEntry(params.assignee.profileId);
      if (provider === null) throw new NotFoundError("Provider profile", params.assignee.profileId);
      if (!provider.profile.enabled) {
        throw new ValidationError(`Provider profile "${params.assignee.profileId}" is disabled`);
      }
      const project = this.deps.store.getProject(run.projectId);
      const mode = startingMode(task.planned, project?.defaultMode);
      if (mode !== undefined && !provider.capabilities.permissionModes.includes(mode)) {
        const needs = mode === "plan" ? "this task needs" : "this project uses";
        throw new ValidationError(
          `${provider.profile.label} has no "${mode}" permission mode, which ${needs}`,
        );
      }
    }
    if (!ASSIGNABLE_TASK_STATUSES.has(task.status)) {
      throw new ConflictError(`Cannot reassign task "${task.id}" while status is "${task.status}"`);
    }
    claims.assertFree(run.id, task.id);
    persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      assignee: params.assignee,
      // Whoever is picked here is to do the work, so a retry does not just finish the review.
      reviewGap: undefined,
    }));
    return { ok: true };
  }

  async retry(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }> {
    this.deps.assertRunUnlocked(params.runId);
    const run = this.deps.persistence.requireRun(params.runId);
    if (run.status !== "running") throw new ConflictError(`Team run "${run.id}" is not running`);
    const task = await this.withoutOutage(run.id, params.taskId);
    if (task.status !== "escalated" && task.status !== "failed") {
      throw new ConflictError(`Task "${task.id}" cannot be retried from status "${task.status}"`);
    }
    await this.change(run, task, () => this.prepareRetry(run, task, params.note?.trim() ?? ""));
    return { ok: true };
  }

  async skip(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }> {
    this.deps.assertRunUnlocked(params.runId);
    const run = this.deps.persistence.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new ConflictError(`Team run "${run.id}" is already ${run.status}`);
    }
    const task = await this.withoutOutage(run.id, params.taskId);
    if (
      task.status === "merged" ||
      task.status === "cancelled" ||
      IN_FLIGHT_TASK_STATUSES.has(task.status)
    ) {
      throw new ConflictError(`Task "${task.id}" cannot be skipped from status "${task.status}"`);
    }
    await this.change(run, task, async () => {
      // Written before the folder goes, which can take seconds: a merge would start meanwhile.
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "skipped",
        activeThreadId: null,
        branch: null,
        escalation: null,
      }));
      if (run.status === "running") this.deps.startRunning(run.id);
      await this.teardown(run, task);
    });
    return { ok: true };
  }

  /**
   * The task, taken from an agent that only waits for its provider to answer: the owner wants
   * something else done with it. It is then as any task whose agent failed.
   */
  private async withoutOutage(runId: string, taskId: string): Promise<TeamTask> {
    const { persistence, stopWaiting } = this.deps;
    const task = persistence.requireTask(runId, taskId);
    if (task.outage === undefined || !IN_FLIGHT_TASK_STATUSES.has(task.status)) return task;
    const threads = this.deps.store
      .listThreads({ projectId: persistence.requireRun(runId).projectId, includeArchived: true })
      .filter(({ team }) => team?.runId === runId && team.taskId === taskId);
    stopWaiting(threads.map(({ id }) => id));
    const until = Date.now() + PUT_DOWN_MS;
    for (;;) {
      const now = persistence.requireTask(runId, taskId);
      if (!IN_FLIGHT_TASK_STATUSES.has(now.status)) return now;
      if (Date.now() > until) {
        throw new ConflictError(
          `Another agent still works on task "${now.planned.id}". Try again when it is done`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private async change(run: TeamRun, task: TeamTask, change: () => Promise<void>): Promise<void> {
    try {
      await this.deps.claims.hold(run.id, task.id, change);
    } finally {
      // The scheduler passed this task over while it was claimed.
      this.deps.driverOf(run.id)?.kickScheduler();
    }
  }

  private async prepareRetry(run: TeamRun, task: TeamTask, note: string): Promise<void> {
    const { persistence } = this.deps;
    if (await canResumeReview(this.deps, task, note)) {
      this.assertUnchanged(run, task);
      // The same round again; reviewers who answered it are not asked twice.
      persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "awaiting_review",
        reviewRound: current.reviewRound - 1,
        escalation: null,
        reviewGap: undefined,
      }));
    } else {
      await this.startOver(run, task, { note, still: () => this.assertUnchanged(run, task) });
    }
    if (note !== "") {
      const user = { role: "user" as const, label: "User", threadId: null };
      persistence.postMessage(run.id, user, "all", `Retrying "${task.planned.id}": ${note}`);
    }
    this.deps.startRunning(run.id);
  }

  /**
   * Readies a task for a new worker. What the last one left is saved first, and the new one goes on
   * from it where that is possible. `still` is asked right before the task is written.
   */
  async startOver(
    run: TeamRun,
    task: TeamTask,
    options: { note?: string; restarts?: number; still?: () => void },
  ): Promise<PriorAttempt | undefined> {
    const { persistence, store } = this.deps;
    const project = store.getProject(run.projectId);
    const kept = project === null ? null : await keepFailedWork(this.deps, run, project, task);
    const unsaved = kept?.unsaved ?? null;
    if (unsaved !== null) {
      persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": the failed attempt's uncommitted work was not committed (${unsaved.error}), so its folder was kept: ${unsaved.path}`,
      );
    }
    const keepWorktrees = canKeepPipelineStages(task) || unsaved !== null;
    await this.teardown(run, task, { keepWorktrees });
    options.still?.();
    const { note = "", restarts } = options;
    persistence.resetTaskForRetry(run.id, task.id, note, kept?.prior, restarts);
    return kept?.prior;
  }

  /** The run may have been cancelled, or have ended, while the task's folder was looked after. */
  private assertUnchanged(run: TeamRun, task: TeamTask): void {
    const { persistence } = this.deps;
    this.deps.assertRunUnlocked(run.id);
    const { status } = persistence.requireRun(run.id);
    if (status !== run.status) {
      throw new ConflictError(`Team run "${run.id}" is ${status} now, so the task was left alone`);
    }
    const now = persistence.requireTask(run.id, task.id).status;
    if (now !== task.status) {
      throw new ConflictError(`Task "${task.id}" is ${now} now, so it was left alone`);
    }
  }

  /**
   * Closes the task's threads. A pipeline task retried at a later stage keeps its shared worktree
   * and branch: the resumed stage continues from the commits the completed stages left there.
   */
  private async teardown(
    run: TeamRun,
    task: TeamTask,
    options: { keepWorktrees?: boolean } = {},
  ): Promise<void> {
    const { store, threads } = this.deps;
    const threadIds = [
      ...new Set([...task.workerThreadIds, ...(task.activeThreadId ? [task.activeThreadId] : [])]),
    ];
    const driver = this.deps.driverOf(run.id);
    if (driver !== undefined) {
      driver.clearTaskVariant(task.id);
      await driver.closeTaskThreads(threadIds);
    } else {
      await Promise.all(
        threadIds.map((id) => threads.closeThreadSession(id).catch(() => undefined)),
      );
    }
    if (options.keepWorktrees === true) return;
    const project = store.getProject(run.projectId);
    if (project !== null) {
      await cleanupThreadWorktrees(this.deps, run.id, project.path, threadIds);
    }
  }
}
