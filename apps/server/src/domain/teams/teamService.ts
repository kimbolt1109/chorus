import {
  ConflictError,
  NotFoundError,
  TeamPlanSchema,
  validateTeamPlan,
  ValidationError,
  type RpcParams,
  type RpcResult,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
} from "@chorus/core";

import { branchNameFor } from "@/domain/git/branchNames.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { canResumeReview, keepFailedWork, type FailedWorkDeps } from "./failedWork.js";
import { turnStartsOn } from "./helperTurns.js";
import type { MemoryProbe } from "./memoryCap.js";
import { cleanUpMergedRun } from "./mergedRunCleanup.js";
import type { TeamBridge } from "./teamBridge.js";
import { TeamIntegration } from "./teamIntegration.js";
import { buildRoutingContext, canKeepPipelineStages, TeamPersistence } from "./teamPersistence.js";
import type {
  CheckCommandRunner,
  HandoffRecorderPort,
  LessonGuidePort,
  TeamServicePort,
} from "./teamPorts.js";
import { TeamRunDriver } from "./teamRunDriver.js";
import { cleanupAllRunWorktrees, cleanupThreadWorktrees } from "./teamSessionPool.js";
import { RETRY_BACKOFF_MS, retryTransientTurns, type Sleep } from "./transientRetry.js";

export interface TeamServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  checkRunner: CheckCommandRunner;
  bridge: TeamBridge;
  worktreesDir: string;
  /** Lazy getter for the loopback HTTP MCP base URL (e.g. "http://127.0.0.1:3001"). */
  bridgeBaseUrl?: () => string | null;
  clock?: () => string;
  idGenerator?: () => string;
  logger?: Logger;
  /** Records each dispatch to a specialist as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Free-memory source for the drivers' parallel cap; omitted means no cap. */
  memory?: MemoryProbe;
  /** The playbook; omitted means no lessons and nothing learned. */
  lessons?: LessonGuidePort;
  /** The wait before a failed turn is tried again; omitted means a real timer. */
  sleep?: Sleep;
}

const TERMINAL_RUN_STATUSES = new Set<TeamRun["status"]>(["completed", "failed", "cancelled"]);
const ASSIGNABLE_TASK_STATUSES = new Set<TeamTaskStatus>([
  "pending",
  "ready",
  "escalated",
  "failed",
]);
const IN_FLIGHT_TASK_STATUSES = new Set<TeamTaskStatus>([
  "running",
  "judging",
  "in_review",
  "merging",
]);

/** Application service owning all Chorus multi-agent team runs, gates, recovery and shutdown. */
export class TeamService implements TeamServicePort {
  private readonly persistence: TeamPersistence;
  private readonly integration: TeamIntegration;
  private readonly drivers = new Map<string, TeamRunDriver>();
  private readonly runLocks = new Map<string, "finishing" | "cancelling">();
  private readonly cancelInFlight = new Map<string, Promise<{ ok: true }>>();
  private readonly bridgeBaseUrl: () => string | null;
  private readonly logger: Logger;
  private readonly deps: TeamServiceDeps;

  constructor(given: TeamServiceDeps) {
    // Every team turn goes through this, so a passing provider error needs no user action.
    const threads = retryTransientTurns(given.threads, {
      sleep: given.sleep,
      onRetry: (threadId, failure) => {
        const thread = given.store.getThread(threadId);
        if (thread?.team == null) return;
        this.persistence.postSystem(
          thread.team.runId,
          `"${thread.title}" hit a provider error (${failure.message}). Trying once more in ${RETRY_BACKOFF_MS / 1000} s.`,
        );
      },
    });
    const deps = { ...given, threads };
    this.deps = deps;
    this.logger = deps.logger ?? getLogger("teams.service");
    this.persistence = new TeamPersistence(deps.store, deps.unitOfWork, {
      clock: deps.clock,
      idGenerator: deps.idGenerator,
    });
    this.bridgeBaseUrl = deps.bridgeBaseUrl ?? (() => null);
    this.integration = new TeamIntegration({
      ...deps,
      logger: this.logger,
      prepareAgentMcp: (binding) => {
        const token = deps.bridge.mintToken(binding);
        const base = this.bridgeBaseUrl();
        const mcpServers =
          base === null
            ? undefined
            : [
                {
                  name: "chorus-team",
                  transport: "http" as const,
                  url: `${base}/mcp/team/${token}`,
                },
              ];
        return { mcpServers, revoke: () => deps.bridge.revokeToken(token) };
      },
      onNotice: (runId, text) => this.persistence.postSystem(runId, text),
      turnStarts: turnStartsOn(this.persistence),
      onHeld: (runId, reason) => {
        this.persistence.updateRun(runId, (run) => ({
          ...run,
          heldForOwner: [...(run.heldForOwner ?? []), reason],
        }));
      },
    });
  }

  async create(params: RpcParams<"teams.create">): Promise<TeamRun> {
    const project = this.deps.store.getProject(params.projectId);
    if (project === null) throw new NotFoundError("project", params.projectId);
    if (!(await this.deps.git.isRepository(project.path))) {
      throw new ValidationError("Team runs require a git repository");
    }
    const baseRef = await this.deps.git.headCommit(project.path);
    if (baseRef === null) {
      throw new ValidationError("Project repository must have at least one commit");
    }
    const { current: baseBranch } = await this.deps.git.branches(project.path);
    const options = this.persistence.resolveTeamOptions(
      params.options,
      this.deps.providers.listEntries(),
    );

    const runId = this.persistence.idGenerator();
    const now = this.persistence.clock();
    const run: TeamRun = {
      id: runId,
      projectId: project.id,
      goal: params.goal,
      status: "planning",
      options,
      plan: null,
      feedback: [],
      conductorThreadId: null,
      baseRef,
      baseBranch,
      integrationBranch: branchNameFor("team", params.goal, runId),
      summary: null,
      failure: null,
      createdAt: now,
      updatedAt: now,
    };

    this.persistence.saveRun(run);
    this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    return run;
  }

  async approvePlan(params: RpcParams<"teams.approvePlan">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (run.status !== "awaiting_plan_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting plan approval`);
    }
    if ((params.plan ?? run.plan) === null) {
      throw new ConflictError(`Team run "${run.id}" has no plan to approve`);
    }
    if (params.plan !== undefined) {
      const parsed = TeamPlanSchema.safeParse(params.plan);
      if (!parsed.success) throw new ValidationError(parsed.error.message);
      const dag = validateTeamPlan(parsed.data);
      if (!dag.ok) throw new ValidationError(dag.reason);
      this.persistence.applyPlan(
        run.id,
        parsed.data,
        (current) => ({ ...current, status: "running", failure: null }),
        { preserveMerged: true },
      );
    } else {
      this.persistence.updateRun(run.id, (current) => ({
        ...current,
        status: "running",
        failure: null,
      }));
    }
    this.ensureDriver(run.id).startRunning();
    return { ok: true };
  }

  async rejectPlan(params: RpcParams<"teams.rejectPlan">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (run.status !== "awaiting_plan_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting plan approval`);
    }
    this.persistence.updateRun(run.id, (current) => ({
      ...current,
      feedback: [...current.feedback, params.feedback],
      status: "planning",
      failure: null,
    }));
    this.postUserMessage(run.id, "all", `Plan feedback: ${params.feedback}`);
    this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    return { ok: true };
  }

  async assign(params: RpcParams<"teams.assign">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new ConflictError(`Team run "${run.id}" is already ${run.status}`);
    }
    if (params.assignee !== null) {
      const provider = this.deps.providers.getEntry(params.assignee.profileId);
      if (provider === null) throw new NotFoundError("Provider profile", params.assignee.profileId);
      if (!provider.profile.enabled) {
        throw new ValidationError(`Provider profile "${params.assignee.profileId}" is disabled`);
      }
    }
    const task = this.requireTask(run.id, params.taskId);
    if (!ASSIGNABLE_TASK_STATUSES.has(task.status)) {
      throw new ConflictError(`Cannot reassign task "${task.id}" while status is "${task.status}"`);
    }
    this.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      assignee: params.assignee,
      // Whoever is picked here is to do the work, so a retry does not just finish the review.
      reviewGap: undefined,
    }));
    return { ok: true };
  }

  async retryTask(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (run.status !== "running") throw new ConflictError(`Team run "${run.id}" is not running`);
    const task = this.requireTask(run.id, params.taskId);
    if (task.status !== "escalated" && task.status !== "failed") {
      throw new ConflictError(`Task "${task.id}" cannot be retried from status "${task.status}"`);
    }

    const note = params.note?.trim() ?? "";
    const work: FailedWorkDeps = { ...this.deps, logger: this.logger };
    if (await canResumeReview(work, task, note)) {
      // The same round again; reviewers who answered it are not asked twice.
      this.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "awaiting_review",
        reviewRound: current.reviewRound - 1,
        escalation: null,
        reviewGap: undefined,
      }));
    } else {
      const project = this.deps.store.getProject(run.projectId);
      const kept = project === null ? null : await keepFailedWork(work, run, project, task);
      const unsaved = kept?.unsaved ?? null;
      if (unsaved !== null) {
        this.persistence.postSystem(
          run.id,
          `Task "${task.planned.id}": the failed attempt's uncommitted work was not committed (${unsaved.error}), so its folder was kept: ${unsaved.path}`,
        );
      }
      const keepWorktrees = canKeepPipelineStages(task) || unsaved !== null;
      await this.teardownTaskResources(run, task, { keepWorktrees });
      this.persistence.resetTaskForRetry(run.id, task.id, note, kept?.prior);
    }
    if (note !== "") this.postUserMessage(run.id, "all", `Retrying "${task.planned.id}": ${note}`);
    this.ensureDriver(run.id).startRunning();
    return { ok: true };
  }

  async skipTask(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new ConflictError(`Team run "${run.id}" is already ${run.status}`);
    }
    const task = this.requireTask(run.id, params.taskId);
    if (
      task.status === "merged" ||
      task.status === "cancelled" ||
      IN_FLIGHT_TASK_STATUSES.has(task.status)
    ) {
      throw new ConflictError(`Task "${task.id}" cannot be skipped from status "${task.status}"`);
    }

    await this.teardownTaskResources(run, task);
    this.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "skipped",
      activeThreadId: null,
      branch: null,
      escalation: null,
    }));
    if (run.status === "running") this.ensureDriver(run.id).startRunning();
    return { ok: true };
  }

  async post(params: RpcParams<"teams.post">): Promise<{ ok: true }> {
    const run = this.requireRun(params.runId);
    this.postUserMessage(run.id, params.to, params.text);
    return { ok: true };
  }

  async finish(params: RpcParams<"teams.finish">): Promise<RpcResult<"teams.finish">> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (run.finalization !== undefined) {
      const { action, commit, url } = run.finalization;
      if (action !== params.action)
        throw new ConflictError(`Team run "${run.id}" is already finished`);
      return { commit, url };
    }
    const canFinish =
      run.status === "awaiting_final_approval" ||
      (run.status === "completed" && run.integrationBranch !== null);
    if (!canFinish) throw new ConflictError(`Team run "${run.id}" is not ready to finish`);
    const project = this.deps.store.getProject(run.projectId);
    if (project === null) throw new NotFoundError("project", run.projectId);

    this.runLocks.set(run.id, "finishing");
    try {
      const outcome = await this.integration.finishRun(run, project.path, params.action);
      this.persistence.updateRun(run.id, (current) => ({
        ...current,
        status: "completed",
        failure: null,
        finalization: { action: params.action, ...outcome },
      }));
      await this.stopDriver(run.id);
      await this.cleanupWorktrees(run, project.path, false);
      if (params.action === "merge") {
        await cleanUpMergedRun({ ...this.deps, logger: this.logger }, run, project.path);
      }
      return outcome;
    } finally {
      this.runLocks.delete(run.id);
    }
  }

  async feedback(params: RpcParams<"teams.feedback">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.requireRun(params.runId);
    if (run.status !== "awaiting_final_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting final approval`);
    }
    this.persistence.updateRun(run.id, (current) => ({
      ...current,
      feedback: [...current.feedback, params.text],
      summary: null,
      status: "planning",
      failure: null,
    }));
    this.postUserMessage(run.id, "all", `Final review feedback: ${params.text}`);
    this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    return { ok: true };
  }

  async cancel(params: RpcParams<"teams.cancel">): Promise<{ ok: true }> {
    const existing = this.cancelInFlight.get(params.runId);
    if (existing !== undefined) return existing;
    this.assertRunUnlocked(params.runId);

    const run = this.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) return { ok: true };

    this.runLocks.set(run.id, "cancelling");
    const task = (async (): Promise<{ ok: true }> => {
      try {
        await this.stopDriver(run.id);
        this.persistence.cancelRunAndTasks(run.id);
        const project = this.deps.store.getProject(run.projectId);
        if (project !== null) await this.cleanupWorktrees(run, project.path, true);
        return { ok: true };
      } finally {
        this.runLocks.delete(run.id);
        this.cancelInFlight.delete(run.id);
      }
    })();
    this.cancelInFlight.set(run.id, task);
    return task;
  }

  notifyQuotaUpdated(): void {
    for (const driver of this.drivers.values()) driver.kickScheduler();
  }

  recoverOnStartup(): void {
    for (const run of this.deps.store.listTeamRuns({ activeOnly: true })) {
      try {
        this.recoverRun(run);
      } catch (error) {
        this.logger.warn("could not resume a team run", { runId: run.id, error });
      }
    }
  }

  private recoverRun(run: TeamRun): void {
    if (run.status === "planning") {
      this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    } else if (run.status === "integrating") {
      this.ensureDriver(run.id).startIntegration();
    } else if (run.status === "running") {
      const routing = buildRoutingContext(
        this.deps.providers.listEntries(),
        {},
        run.options.usageCutoffPercent,
      );
      const hadMerging = this.persistence.resetInterruptedTasks(run, routing);
      this.ensureDriver(run.id).startRunning({ abortDanglingMerge: hadMerging });
    }
  }

  async shutdown(): Promise<void> {
    const active = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all(active.map((driver) => driver.stop()));
    this.deps.bridge.revokeAll();
  }

  /**
   * Closes the task's threads. A pipeline task retried at a later stage keeps its shared worktree
   * and branch: the resumed stage continues from the commits the completed stages left there.
   */
  private async teardownTaskResources(
    run: TeamRun,
    task: TeamTask,
    options: { keepWorktrees?: boolean } = {},
  ): Promise<void> {
    const threadIds = [
      ...new Set([...task.workerThreadIds, ...(task.activeThreadId ? [task.activeThreadId] : [])]),
    ];
    const driver = this.drivers.get(run.id);
    if (driver !== undefined) {
      driver.clearTaskVariant(task.id);
      await driver.closeTaskThreads(threadIds);
    } else {
      await Promise.all(
        threadIds.map((id) => this.deps.threads.closeThreadSession(id).catch(() => undefined)),
      );
    }
    if (options.keepWorktrees === true) return;
    const project = this.deps.store.getProject(run.projectId);
    if (project !== null) {
      await cleanupThreadWorktrees(
        this.deps.store,
        this.deps.git,
        project.path,
        threadIds,
        this.logger,
      );
    }
  }

  private cleanupWorktrees(
    run: TeamRun,
    projectPath: string,
    includeIntegration: boolean,
  ): Promise<void> {
    return cleanupAllRunWorktrees({
      store: this.deps.store,
      git: this.deps.git,
      integration: this.integration,
      run,
      projectPath,
      includeIntegration,
      logger: this.logger,
    });
  }

  private assertRunUnlocked(runId: string): void {
    const lock = this.runLocks.get(runId);
    if (lock !== undefined) throw new ConflictError(`Team run "${runId}" is currently ${lock}`);
  }

  private async stopDriver(runId: string): Promise<void> {
    const driver = this.drivers.get(runId);
    this.drivers.delete(runId);
    if (driver !== undefined) await driver.stop();
    else this.deps.bridge.revokeRunTokens(runId);
  }

  private ensureDriver(runId: string): TeamRunDriver {
    const existing = this.drivers.get(runId);
    if (existing !== undefined) return existing;
    const driver = new TeamRunDriver({
      ...this.deps,
      runId,
      persistence: this.persistence,
      integration: this.integration,
      bridgeBaseUrl: this.bridgeBaseUrl,
      getGlobalActiveSessions: () => this.globalActiveSessions(),
      logger: this.logger,
      onTerminal: (finishedId) => {
        if (this.drivers.get(finishedId) === driver) this.drivers.delete(finishedId);
      },
    });
    this.drivers.set(runId, driver);
    return driver;
  }

  private globalActiveSessions(): Record<string, number> {
    const total: Record<string, number> = {};
    for (const driver of this.drivers.values()) {
      for (const [profileId, count] of Object.entries(driver.activeSessionsByProfile())) {
        total[profileId] = (total[profileId] ?? 0) + count;
      }
    }
    return total;
  }

  private postUserMessage(runId: string, to: string, text: string): void {
    this.persistence.postMessage(runId, { role: "user", label: "User", threadId: null }, to, text);
  }

  private requireRun(runId: string): TeamRun {
    const run = this.persistence.getRun(runId);
    if (run === null) throw new NotFoundError("team run", runId);
    return run;
  }

  private requireTask(runId: string, taskId: string): TeamTask {
    const task = this.persistence.listTasks(runId).find((entry) => entry.id === taskId);
    if (task === undefined) throw new NotFoundError("team task", taskId);
    return task;
  }
}
