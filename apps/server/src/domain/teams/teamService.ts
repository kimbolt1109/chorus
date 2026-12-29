import {
  ConflictError,
  NotFoundError,
  TeamPlanSchema,
  validateTeamPlan,
  ValidationError,
  type RpcParams,
  type RpcResult,
  type TeamRun,
  type Thread,
} from "@chorus/core";

import { branchNameFor } from "@/domain/git/branchNames.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { needsNewPlan } from "./failedRuns.js";
import { guardTaskFolders, isWorkerOpen } from "./folderGuard.js";
import { FolderSettings } from "./folderSettings.js";
import { turnStartsOn } from "./helperTurns.js";
import { mergeBlamesOn } from "./mergeBlames.js";
import type { MemoryProbe } from "./memoryCap.js";
import { cleanUpMergedRun } from "./mergedRunCleanup.js";
import { OutageNotices } from "./outageNotices.js";
import { waitOutOutages } from "./outageRetry.js";
import { OwnerMessages } from "./ownerMessages.js";
import { ProviderOutages } from "./providerOutages.js";
import { TaskActions, TERMINAL_RUN_STATUSES } from "./taskActions.js";
import { TaskClaims } from "./taskClaims.js";
import { clearRunFolder } from "./taskFolders.js";
import type { TeamBridge } from "./teamBridge.js";
import { TeamIntegration } from "./teamIntegration.js";
import { TeamPersistence, type AccountStates } from "./teamPersistence.js";
import type {
  CheckCommandRunner,
  HandoffRecorderPort,
  LessonGuidePort,
  TeamServicePort,
} from "./teamPorts.js";
import { TeamRecovery } from "./teamRecovery.js";
import { TeamRunDriver } from "./teamRunDriver.js";
import { noteUsageLimits, UsageLimits } from "./usageLimits.js";
import { cleanupAllRunWorktrees } from "./runFolders.js";
import { RETRY_BACKOFF_MS, retryTransientTurns, type Sleep } from "./transientRetry.js";
import { leftOutNotice } from "./workerAssignment.js";

export interface TeamServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  checkRunner: CheckCommandRunner;
  bridge: TeamBridge;
  worktreesDir: string;
  /** The same one as the thread service has: a turn waits while the files of its folder are put back. */
  restores: Pick<FolderRestores, "run">;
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

/** Application service owning all Chorus multi-agent team runs, gates, recovery and shutdown. */
export class TeamService implements TeamServicePort {
  private readonly persistence: TeamPersistence;
  private readonly integration: TeamIntegration;
  private readonly ownerMessages: OwnerMessages;
  private readonly claims = new TaskClaims();
  private readonly taskActions: TaskActions;
  private readonly recovery: TeamRecovery;
  private readonly drivers = new Map<string, TeamRunDriver>();
  private readonly runLocks = new Map<string, "finishing" | "cancelling" | "resuming">();
  private closing = false;
  private readonly cancelInFlight = new Map<string, Promise<{ ok: true }>>();
  private readonly bridgeBaseUrl: () => string | null;
  private readonly logger: Logger;
  private readonly deps: TeamServiceDeps & {
    accounts: AccountStates;
    folderSettings: FolderSettings;
  };
  private readonly outages: ProviderOutages;
  private readonly limits: UsageLimits;

  constructor(given: TeamServiceDeps) {
    this.logger = given.logger ?? getLogger("teams.service");
    this.persistence = new TeamPersistence(given.store, given.unitOfWork, {
      clock: given.clock,
      idGenerator: given.idGenerator,
    });
    this.ownerMessages = new OwnerMessages({
      ...given,
      persistence: this.persistence,
      logger: this.logger,
    });
    // Every team turn goes through this, so a passing provider error needs no user action.
    // Each try reads the owner's messages again: what the one before was told may be lost.
    const folderSettings = new FolderSettings(given.git, this.persistence, (runId) =>
      isWorkerOpen(given, runId),
    );
    const guarded = guardTaskFolders(given.threads, { ...given, folderSettings });
    const told = this.ownerMessages.tellBeforeTurns(guarded);
    const once = retryTransientTurns(told, {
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
    const now = () => this.persistence.now();
    this.outages = new ProviderOutages({
      sleep: given.sleep,
      now,
      onEnd: () => this.kickAll(),
    });
    const notices = new OutageNotices({ ...given, persistence: this.persistence });
    const patient = waitOutOutages(once, this.outages, notices);
    this.limits = new UsageLimits({ providers: given.providers, now });
    const threads = noteUsageLimits(patient, this.limits, {
      threadOf: (threadId) => given.store.getThread(threadId),
      now,
      onWorked: (thread) => this.clearParkCount(thread),
    });
    const accounts: AccountStates = {
      unreachable: () => this.outages.unreachable(),
      limits: () => this.limits.known(),
    };
    const deps = { ...given, threads, accounts, folderSettings };
    this.deps = deps;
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
      blames: mergeBlamesOn(this.persistence),
      onHeld: (runId, reason) => {
        this.persistence.note(() =>
          this.persistence.updateRun(runId, (run) => ({
            ...run,
            heldForOwner: [...(run.heldForOwner ?? []), reason],
          })),
        );
      },
    });
    this.taskActions = new TaskActions({
      ...deps,
      persistence: this.persistence,
      claims: this.claims,
      driverOf: (runId) => this.drivers.get(runId),
      startRunning: (runId) => this.ensureDriver(runId).startRunning(),
      outages: this.outages,
      forgetLimits: (profileIds) => this.limits.forget(profileIds),
      assertRunUnlocked: (runId) => this.assertRunUnlocked(runId),
      logger: this.logger,
    });
    this.recovery = new TeamRecovery({
      ...deps,
      persistence: this.persistence,
      integration: this.integration,
      startOver: (run, task, kept) => this.taskActions.startOver(run, task, { kept }),
      driverFor: (runId) => this.ensureDriver(runId),
      logger: this.logger,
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
    const ownList = params.options?.routing ?? this.persistence.ownTeamDefaults()?.routing;
    const leftOut =
      ownList && leftOutNotice(ownList, project.defaultMode, this.deps.providers.listEntries());
    if (leftOut) this.persistence.postSystem(run.id, leftOut);
    this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    return run;
  }

  async approvePlan(params: RpcParams<"teams.approvePlan">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.persistence.requireRun(params.runId);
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
        (current) => ({ ...current, status: "running", failure: null, summary: null }),
        { preserveMerged: true },
      );
    } else {
      this.persistence.updateRun(run.id, (current) => ({
        ...current,
        status: "running",
        failure: null,
        summary: null,
      }));
    }
    this.ensureDriver(run.id).startRunning();
    return { ok: true };
  }

  async rejectPlan(params: RpcParams<"teams.rejectPlan">): Promise<{ ok: true }> {
    this.assertRunUnlocked(params.runId);
    const run = this.persistence.requireRun(params.runId);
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
    await this.recovery.settled(params.runId);
    return this.taskActions.assign(params);
  }

  async retryTask(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }> {
    await this.recovery.settled(params.runId);
    return this.taskActions.retry(params);
  }

  async skipTask(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }> {
    await this.recovery.settled(params.runId);
    return this.taskActions.skip(params);
  }

  async post(params: RpcParams<"teams.post">): Promise<{ ok: true }> {
    this.ownerMessages.post(params.runId, params.to, params.text);
    return { ok: true };
  }

  async finish(params: RpcParams<"teams.finish">): Promise<RpcResult<"teams.finish">> {
    this.assertRunUnlocked(params.runId);
    const run = this.persistence.requireRun(params.runId);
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
    const run = this.persistence.requireRun(params.runId);
    if (run.status !== "awaiting_final_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting final approval`);
    }
    this.persistence.updateRun(run.id, (current) => ({
      ...current,
      feedback: [...current.feedback, params.text],
      status: "planning",
      failure: null,
    }));
    this.postUserMessage(run.id, "all", `Final review feedback: ${params.text}`);
    this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    return { ok: true };
  }

  async cancel(params: RpcParams<"teams.cancel">): Promise<{ ok: true }> {
    await this.recovery.settled(params.runId);
    const existing = this.cancelInFlight.get(params.runId);
    if (existing !== undefined) return existing;
    this.assertRunUnlocked(params.runId);

    const run = this.persistence.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) return { ok: true };

    this.runLocks.set(run.id, "cancelling");
    const task = (async (): Promise<{ ok: true }> => {
      try {
        await this.stopDriver(run.id);
        // Nobody works on the run any more, so a write that is refused now has to come later.
        await this.persistence.insist(() => this.persistence.cancelRunAndTasks(run.id));
        // A retry in the middle of saving its folder sees the cancelled run and stops.
        await this.claims.released(run.id);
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

  async resume(params: RpcParams<"teams.resume">): Promise<{ ok: true }> {
    await this.recovery.settled(params.runId);
    this.assertRunUnlocked(params.runId);
    const run = this.persistence.requireRun(params.runId);
    if (run.status !== "failed") {
      throw new ConflictError("This run has not failed, so there is nothing to resume");
    }
    this.persistence.assertTasksReadable(run.id);
    const project = this.deps.store.getProject(run.projectId);
    let hasMergedWork = false;
    this.runLocks.set(run.id, "resuming");
    try {
      // The driver that failed may still be looking after its folders.
      await this.stopDriver(run.id);
      if (project !== null) {
        await this.integration.assertBranchFree(run, project.path);
        hasMergedWork = await this.integration.hasMergedWork(run, project.path);
      }
    } finally {
      this.runLocks.delete(run.id);
    }
    this.assertRunUnlocked(run.id);
    const plansAgain = needsNewPlan(run, this.persistence.listTasks(run.id), hasMergedWork);
    const resumed = this.persistence.updateRun(run.id, (current) => ({
      ...current,
      status: plansAgain ? "planning" : "running",
      failure: null,
      failedWhile: undefined,
    }));
    if (plansAgain) this.ensureDriver(run.id).startPlanning({ preserveMerged: true });
    else if (resumed !== null) this.recovery.resume(resumed);
    return { ok: true };
  }

  notifyQuotaUpdated(): void {
    this.kickAll();
  }

  /** Its task waits for quota in vain only while no turn gets anywhere. */
  private clearParkCount({ team }: Thread): void {
    if (team == null || team.taskId === null) return;
    const { runId, taskId } = team;
    const task = this.persistence.listTasks(runId).find(({ id }) => id === taskId);
    if (task?.parkCount === undefined) return;
    this.persistence.note(() =>
      this.persistence.updateTask(runId, taskId, (current) => ({
        ...current,
        parkCount: undefined,
      })),
    );
  }

  private kickAll(): void {
    for (const driver of this.drivers.values()) driver.kickScheduler();
  }

  recoverOnStartup(): void {
    this.recovery.recoverAll();
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    const active = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all([
      this.recovery.close(),
      this.claims.released(),
      ...active.map((driver) => driver.stop()),
    ]);
    this.persistence.close();
    this.deps.bridge.revokeAll();
  }

  private async cleanupWorktrees(
    run: TeamRun,
    projectPath: string,
    includeIntegration: boolean,
  ): Promise<void> {
    await cleanupAllRunWorktrees({
      store: this.deps.store,
      git: this.deps.git,
      persistence: this.persistence,
      integration: this.integration,
      run,
      projectPath,
      includeIntegration,
      logger: this.logger,
    });
    const { logger, persistence } = this;
    await clearRunFolder({ ...this.deps, persistence, logger }, run.id, projectPath);
  }

  private assertRunUnlocked(runId: string): void {
    // A retry still busy with a folder would otherwise start a driver that nobody stops.
    if (this.closing) throw new ConflictError("Uriel is closing");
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
      claims: this.claims,
      bridgeBaseUrl: this.bridgeBaseUrl,
      getGlobalActiveSessions: () => this.globalActiveSessions(),
      handOver: (run, task) => this.taskActions.handOver(run, task),
      onSessionFreed: () => {
        for (const [id, other] of this.drivers) if (id !== runId) other.kickScheduler();
      },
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
    const from = { role: "user" as const, label: "User", threadId: null };
    this.persistence.note(() => this.persistence.postMessage(runId, from, to, text));
  }
}
