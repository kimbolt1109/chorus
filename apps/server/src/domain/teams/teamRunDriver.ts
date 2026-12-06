import {
  buildConductorPrompt,
  buildSummaryPrompt,
  nextTeamActions,
  TeamPlanSchema,
  validateTeamPlan,
  type Project,
  type TeamAction,
  type TeamRun,
  type TeamRunStatus,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import type { AskAgentRequest, TeamBridge } from "./teamBridge.js";
import type { TeamIntegration } from "./teamIntegration.js";
import { buildRoutingContext, type TeamPersistence } from "./teamPersistence.js";
import {
  buildAskAgentPrompt,
  buildRosterSummary,
  fallbackSummary,
  runStructuredTurn,
  type CheckOutput,
} from "./teamPrompts.js";
import { TeamReviewMergeRunner } from "./teamReviewMergeRunner.js";
import { describeError, TeamSessionPool } from "./teamSessionPool.js";
import { TeamWorkerRunner } from "./teamWorkerRunner.js";

export interface TeamRunDriverDeps {
  runId: string;
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  worktreesDir: string;
  bridgeBaseUrl: () => string | null;
  getGlobalActiveSessions: () => Record<string, number>;
  onTerminal?: (runId: string) => void;
}

type StartWorkerAction = Extract<TeamAction, { type: "start_worker" }>;

/**
 * Drives one active TeamRun across planning, serialized scheduling (`nextTeamActions`),
 * integration checks + summary, `ask_agent` side turns, and clean cancellation/stop.
 */
export class TeamRunDriver {
  private readonly pool: TeamSessionPool;
  private readonly workers: TeamWorkerRunner;
  private readonly reviewMerge: TeamReviewMergeRunner;
  private readonly controller = new AbortController();
  private readonly unregisterAsk: () => void;
  private readonly phases = new Set<Promise<void>>();
  private stopped = false;
  private planning = false;
  private planningRequested = false;
  private planningPreserveMerged = false;
  private scheduling = false;
  private scheduleRequested = false;
  private integrating = false;

  constructor(private readonly deps: TeamRunDriverDeps) {
    this.pool = new TeamSessionPool({
      store: deps.store,
      persistence: deps.persistence,
      threads: deps.threads,
      git: deps.git,
      bridge: deps.bridge,
      integration: deps.integration,
      worktreesDir: deps.worktreesDir,
      bridgeBaseUrl: deps.bridgeBaseUrl,
    });
    this.workers = new TeamWorkerRunner({
      persistence: deps.persistence,
      threads: deps.threads,
      providers: deps.providers,
      git: deps.git,
      bridge: deps.bridge,
      pool: this.pool,
      getGlobalActiveSessions: deps.getGlobalActiveSessions,
    });
    this.reviewMerge = new TeamReviewMergeRunner({
      store: deps.store,
      persistence: deps.persistence,
      threads: deps.threads,
      git: deps.git,
      bridge: deps.bridge,
      integration: deps.integration,
      pool: this.pool,
    });
    this.unregisterAsk = deps.bridge.registerRunAskHandler(deps.runId, (req) =>
      this.handleAskAgent(req),
    );
  }

  activeSessionsByProfile(): Record<string, number> {
    return this.pool.activeSessionsByProfile();
  }

  startPlanning(options: { preserveMerged?: boolean } = {}): void {
    if (this.isAborted()) return;
    if (this.planning) {
      // A reject/feedback request can land while the finished planning phase is still
      // unwinding; queue it so the run never gets stuck in `planning`.
      this.planningRequested = true;
      this.planningPreserveMerged = this.planningPreserveMerged || options.preserveMerged === true;
      return;
    }
    this.planning = true;
    this.trackPhase(
      this.runPlanning(options.preserveMerged === true).finally(() => {
        this.planning = false;
        const queued = this.planningRequested && !this.isAborted();
        const preserveMerged = this.planningPreserveMerged;
        this.planningRequested = false;
        this.planningPreserveMerged = false;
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

  kickScheduler(): void {
    if (this.isAborted()) return;
    if (this.scheduling) {
      this.scheduleRequested = true;
      return;
    }
    this.drainSchedule();
  }

  /** Stops the driver cleanly without mutating persisted run/task status (used on shutdown). */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.controller.abort();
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
      const conductorId = this.ensureConductorThread(ctx.run, ctx.project);
      const mcp = this.conductorMcp(ctx.run.id, conductorId);
      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId: conductorId,
        prompt: buildConductorPrompt({
          goal: ctx.run.goal,
          projectName: ctx.project.name,
          checkCommand: ctx.run.options.checkCommand ?? ctx.project.checkCommand,
          feedback: ctx.run.feedback,
          previousPlan: ctx.run.plan,
          roster: buildRosterSummary(ctx.run),
        }),
        tag: "chorus-plan",
        schema: TeamPlanSchema,
        mcpServers: mcp.mcpServers,
        signal: this.controller.signal,
        validate: validateTeamPlan,
      });
      if (this.isAborted()) return;
      if (!outcome.ok) {
        if (!outcome.interrupted)
          this.failRun(`Conductor failed to produce a valid plan: ${outcome.reason}`);
        return;
      }
      const nextStatus = ctx.run.options.requirePlanApproval ? "awaiting_plan_approval" : "running";
      this.deps.persistence.applyPlan(
        ctx.run.id,
        outcome.value,
        (current) => ({ ...current, status: nextStatus, failure: null }),
        { preserveMerged },
      );
      if (nextStatus === "running") await this.prepareAndKickScheduler(false);
    } catch (error) {
      if (!this.isAborted()) this.failRun(`Planning failed: ${describeError(error)}`);
    }
  }

  private async prepareAndKickScheduler(abortDanglingMerge: boolean): Promise<void> {
    const ctx = this.loadActiveContext("running");
    if (ctx === null) return;
    try {
      await this.deps.integration.ensureIntegrationWorktree(ctx.run, ctx.project.path);
      if (abortDanglingMerge)
        await this.deps.integration.abortDanglingMerge(ctx.run, ctx.project.path);
    } catch (error) {
      if (!this.isAborted())
        this.failRun(`Could not prepare integration worktree: ${describeError(error)}`);
      return;
    }
    this.kickScheduler();
  }

  private drainSchedule(): void {
    this.scheduling = true;
    try {
      do {
        this.scheduleRequested = false;
        const ctx = this.loadActiveContext("running");
        if (ctx === null) break;
        const tasks = this.deps.persistence.listTasks(ctx.run.id);
        const routing = buildRoutingContext(
          this.deps.providers.listEntries(),
          this.deps.getGlobalActiveSessions(),
          ctx.run.options.usageCutoffPercent,
        );
        const actions = nextTeamActions({
          run: ctx.run,
          tasks,
          active: this.pool.snapshotActive(),
          routing,
        });
        if (actions.length === 0) break;
        this.dispatchActions(ctx.run, ctx.project, tasks, actions);
      } while (this.scheduleRequested && !this.isAborted());
    } finally {
      this.scheduling = false;
    }
  }

  private dispatchActions(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    actions: readonly TeamAction[],
  ): void {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const workerGroups = new Map<string, StartWorkerAction[]>();
    const onSettled = () => this.kickScheduler();
    const signal = this.controller.signal;

    for (const action of actions) {
      if (action.type === "start_worker") {
        const group = workerGroups.get(action.taskId) ?? [];
        group.push(action);
        workerGroups.set(action.taskId, group);
      } else if (action.type === "mark_task") {
        this.deps.persistence.updateTask(run.id, action.taskId, (current) => ({
          ...current,
          status: action.status,
          escalation:
            action.status === "escalated" || action.status === "skipped"
              ? (action.reason ?? current.escalation)
              : null,
        }));
        this.scheduleRequested = true;
      } else if (action.type === "start_judge") {
        const task = byId.get(action.taskId);
        if (task) this.workers.dispatchJudge(run, project, task, action.judge, signal, onSettled);
      } else if (action.type === "start_reviews") {
        const task = byId.get(action.taskId);
        if (task) this.reviewMerge.dispatchReviews(run, project, task, action, signal, onSettled);
      } else if (action.type === "send_back") {
        const task = byId.get(action.taskId);
        if (task) this.reviewMerge.dispatchSendBack(run, task, action.issues, signal, onSettled);
      } else if (action.type === "merge_task") {
        const task = byId.get(action.taskId);
        if (task) this.reviewMerge.dispatchMerge(run, project, task, signal, onSettled);
      } else if (action.type === "start_integration") {
        this.deps.persistence.updateRun(run.id, (current) => ({
          ...current,
          status: "integrating",
        }));
        this.startIntegration();
      } else if (action.type === "fail_run") {
        this.failRun(action.reason);
      }
    }

    for (const [taskId, group] of workerGroups) {
      const task = byId.get(taskId);
      if (task) this.workers.dispatchWorkerGroup(run, project, task, group, signal, onSettled);
    }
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
      const summary = await this.generateFinalSummary(ctx.run, ctx.project, tasks, checkOutput);
      if (this.isAborted()) return;

      const nextStatus = ctx.run.options.requireFinalApproval
        ? "awaiting_final_approval"
        : "completed";
      this.deps.persistence.updateRun(ctx.run.id, (current) => ({
        ...current,
        summary,
        status: nextStatus,
        failure: null,
      }));
      if (nextStatus === "completed") await this.cleanupOnTerminal();
    } catch (error) {
      if (!this.isAborted()) this.failRun(`Integration failed: ${describeError(error)}`);
    }
  }

  private async generateFinalSummary(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    checkOutput: CheckOutput | null,
  ): Promise<string> {
    const conductorId = this.ensureConductorThread(run, project);
    const mcp = this.conductorMcp(run.id, conductorId);
    const outcome = await this.deps.threads.runTeamTurn(
      conductorId,
      {
        text: buildSummaryPrompt({
          goal: run.goal,
          tasks: tasks.map((t) => ({
            title: t.planned.title,
            status: t.status,
            summary: t.result?.summary ?? t.escalation,
          })),
          checkOutput,
        }),
        attachments: [],
      },
      { mcpServers: mcp.mcpServers, signal: this.controller.signal },
    );
    return outcome.status === "completed" && outcome.finalText.trim() !== ""
      ? outcome.finalText.trim()
      : fallbackSummary(run.goal, tasks, checkOutput);
  }

  private async handleAskAgent(request: AskAgentRequest): Promise<string> {
    if (this.isAborted()) throw new Error("Team run is no longer active");
    const target = this.deps.store.getThread(request.targetThreadId);
    if (target === null || target.team?.runId !== this.deps.runId) {
      throw new Error(`Thread "${request.targetThreadId}" does not belong to this run`);
    }
    const signal = AbortSignal.any([this.controller.signal, request.signal]);
    const outcome = await this.deps.threads.runTeamTurn(
      request.targetThreadId,
      { text: buildAskAgentPrompt(request.fromLabel, request.question), attachments: [] },
      { signal },
    );
    if (outcome.status !== "completed") {
      throw new Error(outcome.failure?.message ?? `target agent turn ${outcome.status}`);
    }
    return outcome.finalText.trim();
  }

  private ensureConductorThread(run: TeamRun, project: Project): string {
    if (
      run.conductorThreadId !== null &&
      this.deps.store.getThread(run.conductorThreadId) !== null
    ) {
      return run.conductorThreadId;
    }
    const { thread } = this.pool.openAgentThread({
      runId: run.id,
      projectId: project.id,
      taskId: null,
      role: "conductor",
      title: `Conductor: ${run.goal.slice(0, 48)}`,
      modelRef: run.options.conductor,
      mode: "plan",
      worktree: null,
    });
    this.deps.persistence.updateRun(run.id, (current) => ({
      ...current,
      conductorThreadId: thread.id,
    }));
    return thread.id;
  }

  private conductorMcp(runId: string, threadId: string) {
    return this.pool.mcpForThread({
      runId,
      taskId: null,
      threadId,
      role: "conductor",
      label: "Conductor",
    });
  }

  private loadActiveContext(expected: TeamRunStatus): { run: TeamRun; project: Project } | null {
    if (this.isAborted()) return null;
    const run = this.deps.persistence.getRun(this.deps.runId);
    if (run === null || run.status !== expected) return null;
    const project = this.deps.store.getProject(run.projectId);
    if (project === null) {
      this.failRun(`Project "${run.projectId}" no longer exists`);
      return null;
    }
    return { run, project };
  }

  private failRun(reason: string): void {
    this.deps.persistence.updateRun(this.deps.runId, (current) => ({
      ...current,
      status: "failed",
      failure: { class: "provider_error", message: reason.slice(0, 4096), retryable: true },
    }));
    void this.cleanupOnTerminal();
  }

  private async cleanupOnTerminal(): Promise<void> {
    this.unregisterAsk();
    this.deps.bridge.revokeRunTokens(this.deps.runId);
    await this.pool.closeAllThreads();
    const run = this.deps.persistence.getRun(this.deps.runId);
    if (run?.conductorThreadId) await this.pool.closeThread(run.conductorThreadId);
    this.deps.onTerminal?.(this.deps.runId);
  }

  private trackPhase(promise: Promise<void>): void {
    const wrapped = promise.catch(() => undefined);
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
