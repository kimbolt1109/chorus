import {
  ConflictError,
  isParked,
  sessionsWanted,
  type Project,
  type SchedulerInput,
  type TeamAction,
  type TeamRun,
  type TeamRunStatus,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import {
  asFailed,
  causeOf,
  DONE_TASK_STATUSES,
  OWN_FAULT,
  runFailure,
  UNKNOWN_CAUSE,
  type FailureCause,
} from "./failedRuns.js";
import type { FolderSettings } from "./folderSettings.js";
import { withApprovalNotes } from "./heldTestChanges.js";
import type { MemoryProbe } from "./memoryCap.js";
import { countAgents, RunMemoryCap, waitsForSlot } from "./runMemoryCap.js";
import { givenUpForQuota } from "./quotaStops.js";
import { QuotaWaits } from "./quotaWaits.js";
import type { TaskClaims } from "./taskClaims.js";
import type { AskAgentRequest, TeamBridge } from "./teamBridge.js";
import { TeamChecks } from "./teamChecks.js";
import type { TeamIntegration } from "./teamIntegration.js";
import {
  buildRoutingContext,
  type AccountStates,
  type TeamPersistence,
} from "./teamPersistence.js";
import { NOOP_LESSON_GUIDE } from "./teamLessons.js";
import type { CheckCommandRunner, HandoffRecorderPort, LessonGuidePort } from "./teamPorts.js";
import { TeamReviewMergeRunner } from "./teamReviewMergeRunner.js";
import { TeamReviewRounds } from "./teamReviewRounds.js";
import { describeError, TeamSessionPool } from "./teamSessionPool.js";
import {
  executeAskAgentTurn,
  generateConductorSummary,
  runConductorPlanningTurn,
} from "./teamStructuredTurn.js";
import { TeamWorkerRunner } from "./teamWorkerRunner.js";
import { tryTwice, type Sleep } from "./transientRetry.js";

export interface TeamRunDriverDeps {
  runId: string;
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  folderSettings: FolderSettings;
  /** Tasks the owner is changing right now, which are not to be started or merged. */
  claims: TaskClaims;
  worktreesDir: string;
  /** Turns that would begin in a folder wait while its files are put back. */
  restores: Pick<FolderRestores, "run">;
  bridgeBaseUrl: () => string | null;
  getGlobalActiveSessions: () => Record<string, number>;
  accounts?: AccountStates;
  /** Saves what a task's worker left and readies the task for another account's worker. */
  handOver: (run: TeamRun, task: TeamTask) => Promise<void>;
  /** An agent of this run is done, so another run may be waiting for its account. */
  onSessionFreed?: () => void;
  onTerminal?: (runId: string) => void;
  /** Free-memory source for the parallel cap; without one there is no cap. */
  memory?: MemoryProbe;
  logger?: Logger;
  /** Records each dispatch to a specialist as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Runs the check command before a review; without one, reviewers only get the worker's word. */
  checkRunner?: CheckCommandRunner;
  /** The playbook; omitted means no lessons and nothing learned. */
  lessons?: LessonGuidePort;
  /** The wait before a failed git step is tried again; omitted means a real timer. */
  sleep?: Sleep;
}

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

/**
 * Drives one active TeamRun across planning, serialized scheduling (`nextTeamActions`),
 * integration checks + summary, `ask_agent` side turns, and clean cancellation/stop.
 */
export class TeamRunDriver {
  private readonly pool: TeamSessionPool;
  private readonly workers: TeamWorkerRunner;
  private readonly reviews: TeamReviewRounds;
  private readonly reviewMerge: TeamReviewMergeRunner;
  private readonly logger: Logger;
  private readonly lessons: LessonGuidePort;
  private readonly controller = new AbortController();
  /** Aborted by `stop` alone, while `controller` also ends what a failed run was doing. */
  private readonly stopping = new AbortController();
  private readonly unregisterAsk: () => void;
  private readonly phases = new Set<Promise<void>>();
  private stopped = false;
  private planning = false;
  private planningRequested = false;
  private planningPreserveMerged = true;
  private preparing = false;
  private prepared = false;
  private scheduling = false;
  private scheduleRequested = false;
  /** A pass of the scheduler that the store refused is made again, and one is enough. */
  private isPassKept = false;
  private integrating = false;
  private readonly memoryCap: RunMemoryCap;
  private readonly quotaWaits: QuotaWaits;

  constructor(private readonly deps: TeamRunDriverDeps) {
    this.logger = deps.logger ?? getLogger("teams.driver");
    this.lessons = deps.lessons ?? NOOP_LESSON_GUIDE;
    this.memoryCap = new RunMemoryCap(deps.memory, (runId, text) => {
      deps.persistence.postSystem(runId, text);
    });
    this.quotaWaits = new QuotaWaits({ ...deps, onWake: () => this.kickScheduler() });
    this.pool = new TeamSessionPool({
      ...deps,
      logger: this.logger,
      signal: this.controller.signal,
      onLateEnd: () => this.kickScheduler(),
      hasRoom: (profileId) => this.hasRoom(profileId),
      onSeatLeft: () => {
        this.kickScheduler();
        deps.onSessionFreed?.();
      },
    });
    const checks = new TeamChecks({ ...deps, logger: this.logger });
    this.workers = new TeamWorkerRunner({
      ...deps,
      pool: this.pool,
      checks,
      handOver: (run, task) => this.handOver(run, task),
    });
    const shared = { ...deps, pool: this.pool, logger: this.logger, checks };
    this.reviews = new TeamReviewRounds(shared);
    this.reviewMerge = new TeamReviewMergeRunner(shared);
    this.unregisterAsk = deps.bridge.registerRunAskHandler(deps.runId, (req) =>
      this.handleAskAgent(req),
    );
  }

  activeSessionsByProfile(): Record<string, number> {
    return this.pool.activeSessionsByProfile();
  }

  clearTaskVariant(taskId: string): void {
    this.workers.clearVariant(taskId);
  }

  /** How many agents of a task in flight are at work, or wait for a provider that does not answer. */
  agentsOf(taskId: string): number {
    return this.reviews.reviewersOf(taskId) || this.workers.attemptsOf(taskId) || 1;
  }

  /** Has no more attempts at a task begin. Those under way go on. */
  callOffAttempts(taskId: string): void {
    this.workers.callOffAttempts(taskId);
  }

  /** Whether the review of a task only waits for reviewers, and none of them is at work. */
  canLeaveReview(taskId: string): boolean {
    return this.reviews.canLeave(taskId);
  }

  leaveReview(taskId: string): void {
    this.reviews.leave(taskId);
  }

  async closeTaskThreads(threadIds: readonly string[]): Promise<void> {
    await Promise.all(threadIds.map((id) => this.pool.closeThread(id)));
  }

  startPlanning(options: { preserveMerged?: boolean } = {}): void {
    if (this.isAborted()) return;
    const preserve = options.preserveMerged ?? true;
    if (this.planning) {
      this.planningRequested = true;
      this.planningPreserveMerged = this.planningPreserveMerged || preserve;
      return;
    }
    this.planning = true;
    this.trackPhase(
      this.runPlanning(preserve).finally(() => {
        this.planning = false;
        const queued = this.planningRequested && !this.isAborted();
        const preserveMerged = this.planningPreserveMerged;
        this.planningRequested = false;
        this.planningPreserveMerged = true;
        if (queued) this.startPlanning({ preserveMerged });
      }),
    );
  }

  startRunning(options: { abortDanglingMerge?: boolean } = {}): void {
    if (this.isAborted()) return;
    this.trackPhase(this.prepareAndKickScheduler(options.abortDanglingMerge === true));
  }

  startIntegration(): void {
    if (this.isAborted() || this.integrating) return;
    this.integrating = true;
    this.trackPhase(
      this.runIntegration().finally(() => {
        this.integrating = false;
      }),
    );
  }

  /** `hasLookedForRoom`: quiet sessions were asked to make room for what was held back for that. */
  kickScheduler(hasLookedForRoom = false): void {
    if (this.isAborted() || this.preparing || !this.prepared) return;
    if (this.scheduling) {
      this.scheduleRequested = true;
      return;
    }
    if (this.isPassKept) return;
    this.isPassKept = true;
    const pass = (): void => {
      this.isPassKept = false;
      try {
        this.drainSchedule(hasLookedForRoom);
      } catch (error) {
        this.isPassKept = error instanceof StoreRefusedError;
        throw error;
      }
    };
    this.trackPhase(this.deps.persistence.insist(pass, this.controller.signal));
  }

  /** Stops the driver cleanly without mutating persisted run/task status (used on shutdown). */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.controller.abort();
    this.stopping.abort();
    this.memoryCap.stopLooking();
    this.quotaWaits.stop();
    this.unregisterAsk();
    this.deps.bridge.revokeRunTokens(this.deps.runId);
    const run = this.deps.persistence.getRun(this.deps.runId);
    if (run !== null) await this.pool.interruptRunThreads(run.id, run.projectId);
    await this.waitForAll();
    await this.pool.closeAllThreads();
    if (run?.conductorThreadId) await this.pool.closeThread(run.conductorThreadId);
  }

  private async runPlanning(preserveMerged: boolean): Promise<void> {
    const ctx = this.loadActiveContext("planning");
    if (ctx === null) return;
    try {
      const outcome = await runConductorPlanningTurn({
        ...ctx,
        store: this.deps.store,
        persistence: this.deps.persistence,
        threads: this.deps.threads,
        pool: this.pool,
        signal: this.controller.signal,
        lessons: this.lessons.forPlanner(ctx.run),
      });
      if (this.isAborted()) return;
      if (!outcome.ok) {
        const reason = `Conductor failed to produce a valid plan: ${outcome.reason}`;
        const cause = outcome.unusableReply ? OWN_FAULT : (outcome.failure ?? UNKNOWN_CAUSE);
        await this.planningFailed(ctx.run, ctx.project, reason, cause);
        return;
      }
      const nextStatus = ctx.run.options.requirePlanApproval ? "awaiting_plan_approval" : "running";
      const { persistence } = this.deps;
      const applyPlan = () =>
        persistence.applyPlan(
          ctx.run.id,
          outcome.value,
          (current) => ({
            ...current,
            status: nextStatus,
            failure: null,
            summary: nextStatus === "running" ? null : current.summary,
          }),
          { preserveMerged },
        );
      await persistence.insist(applyPlan, this.controller.signal);
      this.restConductor();
      if (nextStatus === "running") await this.prepareAndKickScheduler(false);
    } catch (error) {
      const reason = `Planning failed: ${describeError(error)}`;
      if (this.isAborted()) return;
      await this.planningFailed(ctx.run, ctx.project, reason, causeOf(error));
    }
  }

  /** Work that is merged can still be finished, so only a run with none of it fails. */
  private async planningFailed(
    run: TeamRun,
    project: Project,
    reason: string,
    cause: FailureCause,
  ): Promise<void> {
    const { runId, persistence } = this.deps;
    const hasMergedWork = await this.hasMergedWork(run, project);
    if (this.isAborted()) return;
    if (!hasMergedWork) {
      this.failRun(reason, cause);
      return;
    }
    const why = /[.!?]$/.test(reason) ? reason : `${reason}.`;
    const next =
      "Your feedback is kept. Finish with what is merged, or send feedback to try again.";
    const endPlanning = (current: TeamRun): TeamRun => ({
      ...current,
      status: "awaiting_final_approval",
      failure: runFailure(`${why.slice(0, 3000)} ${next}`, cause),
    });
    await persistence.insist(
      () => persistence.updateRun(runId, endPlanning),
      this.controller.signal,
    );
    this.restConductor();
  }

  private async hasMergedWork(run: TeamRun, project: Project): Promise<boolean> {
    try {
      return await this.deps.integration.hasMergedWork(run, project.path);
    } catch (error) {
      this.logger.warn("could not look for merged work", { runId: run.id, error });
      return this.deps.persistence.listTasks(run.id).some((task) => task.status === "merged");
    }
  }

  /** No task of this plan was merged, but what an earlier plan merged can still be finished. */
  private async endWithoutMerges(run: TeamRun, project: Project, reason: string): Promise<void> {
    const hasMergedWork = await this.hasMergedWork(run, project);
    const isStillOver =
      this.loadActiveContext("running") !== null &&
      this.deps.persistence.listTasks(run.id).every((task) => DONE_TASK_STATUSES.has(task.status));
    if (!isStillOver) return;
    if (!hasMergedWork) {
      this.failRun(reason, UNKNOWN_CAUSE);
      return;
    }
    await this.deps.persistence.insist(() => this.integrate(run.id), this.controller.signal);
  }

  private integrate(runId: string): void {
    this.deps.persistence.updateRun(runId, (current) => ({ ...current, status: "integrating" }));
    this.startIntegration();
  }

  private async prepareAndKickScheduler(abortDanglingMerge: boolean): Promise<void> {
    if (this.preparing) return;
    const ctx = this.loadActiveContext("running");
    if (ctx === null) return;
    this.preparing = true;
    const prepare = async () => {
      await this.deps.integration.ensureIntegrationWorktree(ctx.run, ctx.project.path);
      if (abortDanglingMerge) {
        await this.deps.integration.abortDanglingMerge(ctx.run, ctx.project.path);
      }
    };
    try {
      // Failing the run stops every worker of it, which one busy moment of git is not worth.
      await tryTwice(prepare, {
        sleep: this.deps.sleep,
        signal: this.controller.signal,
        onRetry: (error) =>
          this.logger.warn("a git step failed; trying it once more", { runId: ctx.run.id, error }),
      });
      this.prepared = true;
    } catch (error) {
      if (!this.isAborted()) {
        const reason = `Could not prepare integration worktree: ${describeError(error)}`;
        this.failRun(reason, causeOf(error));
      }
      return;
    } finally {
      this.preparing = false;
    }
    this.kickScheduler();
  }

  private drainSchedule(hasLookedForRoom: boolean): void {
    this.scheduling = true;
    this.memoryCap.stopLooking();
    try {
      do {
        this.scheduleRequested = false;
        const ctx = this.loadActiveContext("running");
        if (ctx === null) break;
        this.pool.seats.seatReturning();
        const input = this.schedulerInput(ctx);
        const wanted = this.memoryCap.nextActions(input, hasLookedForRoom);
        const actions = this.deps.claims.withoutClaimed(ctx.run.id, wanted);
        if (actions.length === 0) break;
        this.dispatchActions(ctx.run, ctx.project, input.tasks, actions);
      } while (this.scheduleRequested && !this.isAborted());
    } finally {
      this.scheduling = false;
    }
    const ctx = this.loadActiveContext("running");
    if (ctx === null) return;
    this.quotaWaits.wakeLater();
    const { persistence } = this.deps;
    const isWorkWaiting =
      this.pool.seats.isAnyoneWaiting ||
      persistence
        .listTasks(this.deps.runId)
        .some((task) => waitsForSlot(task) && !isParked(task, persistence.now()));
    this.memoryCap.lookAgainLater(isWorkWaiting, () => this.kickScheduler());
    if (isWorkWaiting) this.trackPhase(this.makeRoom(ctx));
  }

  private schedulerInput({ run, project }: { run: TeamRun; project: Project }): SchedulerInput {
    return {
      run,
      tasks: this.deps.persistence.listTasks(run.id),
      active: this.pool.snapshotActive(),
      routing: buildRoutingContext({
        entries: this.deps.providers.listEntries(),
        now: this.deps.persistence.now(),
        options: run.options,
        activeSessions: this.deps.getGlobalActiveSessions(),
        workerMode: project.defaultMode,
        accounts: this.deps.accounts,
      }),
    };
  }

  /** Whether one more agent of this run may open a session on the account now. */
  private hasRoom(profileId: string): boolean {
    const run = this.deps.persistence.getRun(this.deps.runId);
    const entry = this.deps.providers.getEntry(profileId);
    if (run === null || entry === null) return true;
    const open = this.deps.getGlobalActiveSessions()[profileId] ?? 0;
    const active = this.pool.snapshotActive();
    return (
      open < entry.profile.maxConcurrentSessions &&
      countAgents(active) < this.memoryCap.slotLimit(run, active)
    );
  }

  /** Rests chats and agents that have been quiet for a while, so that waiting work can start. */
  private async makeRoom(ctx: { run: TeamRun; project: Project }): Promise<void> {
    const { run } = ctx;
    const reason = "a team run waits for free memory";
    const shouldLook = await this.memoryCap
      .makeRoom(
        run,
        () => this.pool.snapshotActive(),
        () => sessionsWanted(this.schedulerInput(ctx)),
        (hasRoom) =>
          this.deps.threads.restQuietSessions(() => this.isAborted() || hasRoom(), reason),
      )
      .catch((error: unknown) => {
        this.logger.warn("could not put quiet sessions to rest", { runId: run.id, error });
        return this.memoryCap.isHoldingBack;
      });
    if (shouldLook) this.kickScheduler(true);
  }

  private dispatchActions(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    actions: readonly TeamAction[],
  ): void {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const workerGroups = new Map<string, StartWorkerAction[]>();
    const onSettled = () => {
      this.kickScheduler();
      this.deps.onSessionFreed?.();
    };
    const signal = this.controller.signal;

    for (const action of actions) {
      if (action.type === "start_worker") {
        const group = workerGroups.get(action.taskId) ?? [];
        group.push(action);
        workerGroups.set(action.taskId, group);
      } else if (action.type === "mark_task") {
        this.deps.persistence.updateTask(run.id, action.taskId, (current) => ({
          ...(action.code === "no_quota" ? givenUpForQuota(current) : current),
          status: action.status,
          escalation:
            action.status === "escalated" || action.status === "skipped"
              ? (action.reason ?? current.escalation)
              : null,
          escalationCode: action.code,
        }));
        this.scheduleRequested = true;
      } else if (action.type === "park_task") {
        this.quotaWaits.park(action);
        this.scheduleRequested = true;
      } else if (action.type === "hand_over") {
        const task = byId.get(action.taskId);
        if (task) this.handOver(run, task);
      } else if (action.type === "start_judge") {
        const task = byId.get(action.taskId);
        if (task) this.workers.dispatchJudge(run, project, task, action.judge, signal, onSettled);
      } else if (action.type === "start_pipeline_stage") {
        const task = byId.get(action.taskId);
        if (task) {
          this.workers.dispatchPipelineStage(run, project, task, action, signal, onSettled);
        }
      } else if (action.type === "start_reviews") {
        const task = byId.get(action.taskId);
        if (task) this.reviews.open(run, project, task, action, signal, onSettled);
      } else if (action.type === "seat_reviewers") {
        const task = byId.get(action.taskId);
        if (task) this.reviews.seat(task, action);
      } else if (action.type === "send_back") {
        const task = byId.get(action.taskId);
        if (task) this.reviewMerge.dispatchSendBack(run, task, action.issues, signal, onSettled);
      } else if (action.type === "merge_task") {
        const task = byId.get(action.taskId);
        if (task) this.reviewMerge.dispatchMerge(run, project, task, signal, onSettled);
      } else if (action.type === "start_integration") {
        this.integrate(run.id);
      } else if (action.type === "fail_run") {
        this.trackPhase(this.endWithoutMerges(run, project, action.reason));
      }
    }

    for (const [taskId, group] of workerGroups) {
      const task = byId.get(taskId);
      if (task) this.workers.dispatchWorkerGroup(run, project, task, group, signal, onSettled);
    }
  }

  private handOver(run: TeamRun, task: TeamTask): void {
    this.trackPhase(
      this.deps.handOver(run, task).catch((error: unknown) => {
        // The owner did something else with the task meanwhile.
        if (this.isAborted() || error instanceof ConflictError) return;
        const reason = `Another account could not take this task over: ${describeError(error)}`;
        this.pool.escalateTask(run.id, task.id, reason);
      }),
    );
  }

  private async runIntegration(): Promise<void> {
    const ctx = this.loadActiveContext("integrating");
    if (ctx === null) return;
    try {
      const tasks = this.deps.persistence.listTasks(ctx.run.id);
      const checkOutput = await this.deps.integration.runIntegrationChecks(
        ctx.run,
        ctx.project,
        tasks,
        this.controller.signal,
      );
      if (this.isAborted()) return;

      if (checkOutput !== null && !checkOutput.passed) {
        if (!ctx.run.options.requireFinalApproval) {
          const reason = `Integration check "${checkOutput.command}" failed after fixer attempts`;
          this.failRun(reason, OWN_FAULT);
          return;
        }
        this.deps.persistence.postSystem(
          ctx.run.id,
          `Warning: integration check \`${checkOutput.command}\` failed after fixer attempts. Review before approving.`,
        );
      }

      const summary = await generateConductorSummary({
        ...ctx,
        tasks,
        checkOutput,
        store: this.deps.store,
        persistence: this.deps.persistence,
        threads: this.deps.threads,
        pool: this.pool,
        signal: this.controller.signal,
      });
      if (this.isAborted()) return;

      const { persistence } = this.deps;
      const endRun = (current: TeamRun): TeamRun => {
        // Read here: a fixer may have weakened a test during the check above.
        const held = current.heldForOwner ?? [];
        const needsOwner = current.options.requireFinalApproval || held.length > 0;
        return {
          ...current,
          summary: withApprovalNotes(summary, held),
          status: needsOwner ? "awaiting_final_approval" : "completed",
          failure: null,
        };
      };
      const ended = await persistence.insist(
        () => persistence.updateRun(ctx.run.id, endRun),
        this.controller.signal,
      );
      this.restConductor();
      this.learnFromRun();
      if (ended?.status === "completed") await this.cleanupOnTerminal({ removeWorktrees: false });
    } catch (error) {
      const reason = `Integration failed: ${describeError(error)}`;
      if (!this.isAborted()) this.failRun(reason, causeOf(error));
    }
  }

  /** Its next turn is the summary, or a new plan once the owner has answered: often much later. */
  private restConductor(): void {
    const threadId = this.deps.persistence.getRun(this.deps.runId)?.conductorThreadId ?? null;
    if (threadId === null || this.planningRequested) return;
    this.trackPhase(this.pool.restThread(threadId));
  }

  private handleAskAgent(request: AskAgentRequest): Promise<string> {
    const { targetThreadId } = request;
    let wasAtRest = false;
    const task = (async () => {
      if (this.isAborted()) throw new Error("Team run is no longer active");
      wasAtRest = !this.deps.threads.listActiveSessions().some(({ id }) => id === targetThreadId);
      return executeAskAgentTurn({
        runId: this.deps.runId,
        request,
        store: this.deps.store,
        persistence: this.deps.persistence,
        threads: this.deps.threads,
        pool: this.pool,
        folderSettings: this.deps.folderSettings,
        signal: AbortSignal.any([this.controller.signal, request.signal]),
      });
    })();
    const restAgain = async (): Promise<void> => {
      if (wasAtRest && !this.isAborted()) await this.pool.restThread(targetThreadId);
    };
    this.trackPhase(task.then(restAgain, restAgain));
    return task;
  }

  private loadActiveContext(expected: TeamRunStatus): { run: TeamRun; project: Project } | null {
    if (this.isAborted()) return null;
    const run = this.deps.persistence.getRun(this.deps.runId);
    if (run === null || run.status !== expected) return null;
    const project = this.deps.store.getProject(run.projectId);
    if (project === null) {
      this.failRun(`Project "${run.projectId}" no longer exists`, OWN_FAULT);
      return null;
    }
    return { run, project };
  }

  private learnFromRun(): void {
    const { runId, persistence } = this.deps;
    this.lessons.runSettled(runId, (text) => {
      persistence.postSystem(runId, text);
    });
  }

  private failRun(reason: string, cause: FailureCause): void {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.trackPhase(this.endAsFailed(reason, cause));
  }

  private async endAsFailed(reason: string, cause: FailureCause): Promise<void> {
    const { runId, persistence } = this.deps;
    await persistence.insist(
      () => persistence.updateRun(runId, (current) => asFailed(current, reason, cause)),
      this.stopping.signal,
    );
    this.learnFromRun();
    await this.cleanupOnTerminal({ removeWorktrees: true }).catch((error: unknown) => {
      this.logger.warn("team run failure cleanup failed", { runId, error });
    });
  }

  private async cleanupOnTerminal(opts: { removeWorktrees: boolean }): Promise<void> {
    this.memoryCap.stopLooking();
    this.quotaWaits.stop();
    this.unregisterAsk();
    this.deps.bridge.revokeRunTokens(this.deps.runId);
    const run = this.deps.persistence.getRun(this.deps.runId);
    if (opts.removeWorktrees && run !== null) {
      await this.pool.interruptRunThreads(run.id, run.projectId);
    }
    await this.pool.closeAllThreads();
    if (run?.conductorThreadId) await this.pool.closeThread(run.conductorThreadId);
    if (opts.removeWorktrees && run !== null) {
      // Until its last turn has ended, a folder may still be written to.
      await this.pool.waitForIdle();
      // A skip or retry looks after its task's folder itself.
      await this.deps.claims.released(run.id);
      const project = this.deps.store.getProject(run.projectId);
      if (project !== null) await this.pool.cleanupFailedRun(run, project.path);
    }
    this.deps.onTerminal?.(this.deps.runId);
  }

  private trackPhase(promise: Promise<void>): void {
    const wrapped = promise.catch((error: unknown) => {
      if (this.isAborted()) return;
      this.logger.error("a step of a team run ended in an error", {
        runId: this.deps.runId,
        error,
      });
    });
    this.phases.add(wrapped);
    void wrapped.finally(() => {
      this.phases.delete(wrapped);
    });
  }

  private async waitForAll(): Promise<void> {
    await this.pool.waitForIdle();
    while (this.phases.size > 0) await Promise.allSettled([...this.phases]);
    await this.pool.waitForIdle();
  }

  private isAborted(): boolean {
    return this.stopped || this.controller.signal.aborted;
  }
}
