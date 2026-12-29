import {
  ConflictError,
  isSameModelRef,
  NotFoundError,
  startingMode,
  ValidationError,
  type ModelRef,
  type PriorAttempt,
  type RpcParams,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
  workerPreferences,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import type { Logger } from "@/lib/logger.js";

import { canMergeAgain, canResumeReview, keepFailedWork } from "./failedWork.js";
import type { FolderSettings } from "./folderSettings.js";
import type { ProviderOutages } from "./providerOutages.js";
import { OUT_OF_QUOTA } from "./quotaStops.js";
import { canChangeHands } from "./quotaWaits.js";
import type { TaskClaims } from "./taskClaims.js";
import { cleanupThreadWorktrees } from "./taskFolders.js";
import {
  canKeepPipelineStages,
  type KeptOnRetry,
  type TeamPersistence,
  withRetryNote,
} from "./teamPersistence.js";
import type { TeamRunDriver } from "./teamRunDriver.js";

/** The accounts a task works on or waits for; before its first start, those it may start on. */
function accountsOf(run: TeamRun, { parked, assignee, planned }: TeamTask): string[] {
  const own = [parked, assignee].flatMap((account) => (account == null ? [] : [account.profileId]));
  if (own.length > 0) return own;
  return workerPreferences(run.options.routing, planned).map(({ profileId }) => profileId);
}

export interface TaskActionsDeps {
  store: Store;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed">;
  persistence: TeamPersistence;
  claims: TaskClaims;
  /** The run's driver when it has one; the task's threads are then closed through it. */
  driverOf: (runId: string) => TeamRunDriver | undefined;
  startRunning: (runId: string) => void;
  /** The agents that wait for a provider that does not answer. */
  outages: Pick<ProviderOutages, "isWaiting" | "giveUp">;
  /** Has these accounts tried again, and all whose usage limit nobody knows the end of. */
  forgetLimits: (profileIds: readonly string[]) => void;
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

/** What the scheduler takes up by itself, with the work that is there. */
const GOES_ON_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "awaiting_judge",
  "awaiting_review",
  "reviewed",
  "passed",
  "merged",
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
    if (params.assignee !== null) {
      const { planned } = persistence.requireTask(run.id, params.taskId);
      const provider = providers.getEntry(params.assignee.profileId);
      if (provider === null) throw new NotFoundError("Provider profile", params.assignee.profileId);
      if (!provider.profile.enabled) {
        throw new ValidationError(`Provider profile "${params.assignee.profileId}" is disabled`);
      }
      const project = this.deps.store.getProject(run.projectId);
      const mode = startingMode(planned, project?.defaultMode);
      if (mode !== undefined && !provider.capabilities.permissionModes.includes(mode)) {
        const needs = mode === "plan" ? "this task needs" : "this project uses";
        throw new ValidationError(
          `${provider.profile.label} has no "${mode}" permission mode, which ${needs}`,
        );
      }
    }
    // An agent that waits is only stopped once the account can take the task.
    const task = await this.withoutOutage(run, params.taskId);
    const isWaiting = task.parked !== undefined && canChangeHands(task);
    if (!ASSIGNABLE_TASK_STATUSES.has(task.status) && !isWaiting) {
      throw new ConflictError(`Cannot reassign task "${task.id}" while status is "${task.status}"`);
    }
    claims.assertFree(run.id, task.id);
    const give = () =>
      persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        assignee: params.assignee,
        // Whoever is picked here is to do the work, so a retry does not just finish the review.
        reviewGap: undefined,
      }));
    if (isWaiting || isAnothersWork(task, params.assignee)) {
      await this.change(run, task, async () => {
        if (isAnothersWork(task, params.assignee)) await this.takeWork(run, task);
        give();
      });
    } else {
      give();
    }
    return { ok: true };
  }

  /** Readies a task for another account's worker, which goes on from what this one's left. */
  async handOver(run: TeamRun, task: TeamTask): Promise<void> {
    await this.change(run, task, () => this.saveForAnother(run, task));
  }

  async retry(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }> {
    this.deps.assertRunUnlocked(params.runId);
    const run = this.deps.persistence.requireRun(params.runId);
    if (run.status !== "running") throw new ConflictError(`Team run "${run.id}" is not running`);
    const before = this.deps.persistence.requireTask(run.id, params.taskId);
    const task = await this.withoutOutage(run, params.taskId);
    // Without the agent that waited, the task goes on with what the others have done.
    const goesOn = before.outage !== undefined && GOES_ON_TASK_STATUSES.has(task.status);
    if (goesOn) return { ok: true };
    // A resolver may be of any account, so for a merge one that is without quota is still avoided.
    const note = params.note?.trim() ?? "";
    if (!canMergeAgain(task, note)) this.deps.forgetLimits(accountsOf(run, task));
    if (task.parked !== undefined) {
      await this.goOnNow(run, task, note);
      return { ok: true };
    }
    if (task.status !== "escalated" && task.status !== "failed") {
      throw new ConflictError(`Task "${task.id}" cannot be retried from status "${task.status}"`);
    }
    await this.change(run, task, () => this.prepareRetry(run, task, note));
    return { ok: true };
  }

  async skip(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }> {
    this.deps.assertRunUnlocked(params.runId);
    const run = this.deps.persistence.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new ConflictError(`Team run "${run.id}" is already ${run.status}`);
    }
    const task = await this.withoutOutage(run, params.taskId);
    const isInFlight =
      IN_FLIGHT_TASK_STATUSES.has(task.status) &&
      (task.parked === undefined || this.deps.driverOf(run.id)?.canLeaveReview(task.id) !== true);
    if (task.status === "merged" || task.status === "cancelled" || isInFlight) {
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
        reviewPanel: undefined,
      }));
      this.deps.driverOf(run.id)?.leaveReview(task.id);
      if (run.status === "running") this.deps.startRunning(run.id);
      await this.teardown(run, task);
    });
    return { ok: true };
  }

  /**
   * The task, taken from an agent that only waits for its provider to answer: the owner wants
   * something else done with it. It is then as any task whose agent failed. While another agent is
   * at work on it, nothing is stopped.
   */
  private async withoutOutage(run: TeamRun, taskId: string): Promise<TeamTask> {
    const { persistence, claims, outages } = this.deps;
    const task = persistence.requireTask(run.id, taskId);
    if (task.outage === undefined || !IN_FLIGHT_TASK_STATUSES.has(task.status)) return task;
    const stillAtWork = new ConflictError(
      `Another agent still works on task "${task.planned.id}". Try again when it is done`,
    );
    const driver = this.deps.driverOf(run.id);
    const waiting = this.deps.store
      .listThreads({ projectId: run.projectId, includeArchived: true })
      .filter(({ team }) => team?.runId === run.id && team.taskId === taskId)
      .map(({ id }) => id)
      .filter((id) => outages.isWaiting(id));
    if (waiting.length < (driver?.agentsOf(taskId) ?? 1)) throw stillAtWork;
    try {
      // Claimed, so that the scheduler does not take up what is left before the owner's wish is done.
      return await claims.hold(run.id, taskId, async () => {
        driver?.callOffAttempts(taskId);
        outages.giveUp(waiting);
        const until = Date.now() + PUT_DOWN_MS;
        for (;;) {
          this.deps.assertRunUnlocked(run.id);
          const now = persistence.requireTask(run.id, taskId);
          if (!IN_FLIGHT_TASK_STATUSES.has(now.status)) return now;
          if (Date.now() > until) throw stillAtWork;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      });
    } finally {
      // The caller goes on first. If it refuses, the scheduler still has to look at the task again.
      setImmediate(() => this.deps.driverOf(run.id)?.kickScheduler());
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

  /** Ends the wait of a task for quota: its owner wants it done with what there is. */
  private async goOnNow(run: TeamRun, task: TeamTask, note: string): Promise<void> {
    const { persistence, providers } = this.deps;
    const { profileId, canStartAnyway } = task.parked!;
    if (!canStartAnyway) await providers.refreshQuota(profileId).catch(() => undefined);
    persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      parked: undefined,
      parkCount: undefined,
      ...(canStartAnyway ? { isPastCutoff: true } : {}),
      planned:
        note === ""
          ? current.planned
          : { ...current.planned, brief: withRetryNote(current.planned.brief, note) },
    }));
    this.deps.driverOf(run.id)?.kickScheduler();
  }

  /** Takes a task from the account that was cut off while it worked on it. */
  private async takeWork(run: TeamRun, task: TeamTask): Promise<void> {
    if (task.planned.topology === "solo" || task.approach !== undefined) {
      await this.saveForAnother(run, task);
      return;
    }
    // The next stage goes on in the same folder.
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      cutOffThreadId: undefined,
    }));
  }

  private async saveForAnother(run: TeamRun, task: TeamTask): Promise<void> {
    await this.startOver(
      run,
      { ...task, escalation: OUT_OF_QUOTA },
      {
        kept: {
          restarts: task.restarts,
          cutOffRound: task.cutOffRound,
          approach: task.approach,
        },
        keepsReview: task.reviewRound > 0,
        still: () => this.assertUnchanged(run, task),
      },
    );
  }

  private async prepareRetry(run: TeamRun, task: TeamTask, note: string): Promise<void> {
    const { persistence } = this.deps;
    if (canMergeAgain(task, note)) {
      this.assertUnchanged(run, task);
      persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "passed",
        escalation: null,
      }));
    } else if (await canResumeReview(this.deps, task, note)) {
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
      // One that lacked only quota is not debated again, and what its implementer left is kept.
      const lackedQuota = task.escalationCode === "no_quota" || task.cutOffThreadId !== undefined;
      const kept = lackedQuota ? { approach: task.approach } : {};
      await this.startOver(run, task, { note, kept, still: () => this.assertUnchanged(run, task) });
    }
    if (note !== "") {
      const user = { role: "user" as const, label: "User", threadId: null };
      const text = `Retrying "${task.planned.id}": ${note}`;
      persistence.note(() => persistence.postMessage(run.id, user, "all", text));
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
    options: {
      note?: string;
      kept?: KeptOnRetry;
      /** The rounds and verdicts so far stand, as long as the branch they are about is kept. */
      keepsReview?: boolean;
      still?: () => void;
    },
  ): Promise<PriorAttempt | undefined> {
    const { persistence, store } = this.deps;
    const project = store.getProject(run.projectId);
    const { note = "", kept } = options;
    const isAlone = task.planned.topology === "solo" || kept?.approach !== undefined;
    const work =
      project === null ? null : await keepFailedWork(this.deps, run, project, task, isAlone);
    const unsaved = work?.unsaved ?? null;
    if (unsaved !== null) {
      persistence.postSystem(
        run.id,
        `Task "${task.planned.id}": the failed attempt's uncommitted work was not committed (${unsaved.error}), so its folder was kept: ${unsaved.path}`,
      );
    }
    if (work?.lostBranch !== undefined) {
      persistence.postSystem(
        run.id,
        `Task "${task.planned.id}" starts over: its branch ${work.lostBranch} is gone, and the work so far with it.`,
      );
    }
    // The next stage goes on in a new folder when a check left something in this one.
    const keepsStageFolder = canKeepPipelineStages(task) && task.checkLeft !== true;
    const keepWorktrees = keepsStageFolder || unsaved !== null;
    await this.teardown(run, task, { keepWorktrees });
    options.still?.();
    const keepsReview = options.keepsReview === true && work?.prior.branch !== undefined;
    const prior = work && { ...work.prior, ...(keepsReview ? { keepsReview } : {}) };
    persistence.resetTaskForRetry(run.id, task.id, note, prior ?? undefined, kept);
    return prior ?? undefined;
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

/** Whether a usage limit cut off the work of an account that is not the one picked now. */
function isAnothersWork(task: TeamTask, next: ModelRef | null): boolean {
  const isCutOff =
    task.status === "ready" ? task.cutOffThreadId !== undefined : task.status === "reviewed";
  if (!isCutOff) return false;
  return next === null || task.assignee === null || !isSameModelRef(task.assignee, next);
}
