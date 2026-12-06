import {
  ConflictError,
  NotFoundError,
  TeamPlanSchema,
  validateTeamPlan,
  ValidationError,
  type RpcParams,
  type RpcResult,
  type ShellEvent,
  type TeamEvent,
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

import type { TeamBridge } from "./teamBridge.js";
import { TeamIntegration } from "./teamIntegration.js";
import { TeamPersistence, withRetryNote } from "./teamPersistence.js";
import type { CheckCommandRunner, TeamServicePort } from "./teamPorts.js";
import { TeamRunDriver } from "./teamRunDriver.js";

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
}

const TERMINAL_RUN_STATUSES = new Set<TeamRun["status"]>(["completed", "failed", "cancelled"]);
const TERMINAL_TASK_STATUSES = new Set<TeamTaskStatus>([
  "merged",
  "failed",
  "skipped",
  "cancelled",
]);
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
  private readonly bridgeBaseUrl: () => string | null;

  constructor(private readonly deps: TeamServiceDeps) {
    this.persistence = new TeamPersistence(deps.store, deps.unitOfWork, {
      clock: deps.clock,
      idGenerator: deps.idGenerator,
    });
    this.bridgeBaseUrl = deps.bridgeBaseUrl ?? (() => null);
    this.integration = new TeamIntegration({
      git: deps.git,
      threads: deps.threads,
      checkRunner: deps.checkRunner,
      providers: deps.providers,
      worktreesDir: deps.worktreesDir,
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
      onNotice: (runId, text) => {
        this.persistence.postSystem(runId, text);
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
    this.ensureDriver(run.id).startPlanning();
    return run;
  }

  async approvePlan(params: RpcParams<"teams.approvePlan">): Promise<{ ok: true }> {
    const run = this.requireRun(params.runId);
    if (run.status !== "awaiting_plan_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting plan approval`);
    }
    const plan = params.plan ?? run.plan;
    if (plan === null) throw new ConflictError(`Team run "${run.id}" has no plan to approve`);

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
    this.ensureDriver(run.id).startPlanning();
    return { ok: true };
  }

  async assign(params: RpcParams<"teams.assign">): Promise<{ ok: true }> {
    const run = this.requireRun(params.runId);
    const task = this.requireTask(run.id, params.taskId);
    if (!ASSIGNABLE_TASK_STATUSES.has(task.status)) {
      throw new ConflictError(`Cannot reassign task "${task.id}" while status is "${task.status}"`);
    }
    this.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      assignee: params.assignee,
    }));
    return { ok: true };
  }

  async retryTask(params: RpcParams<"teams.retryTask">): Promise<{ ok: true }> {
    const run = this.requireRun(params.runId);
    if (run.status !== "running") throw new ConflictError(`Team run "${run.id}" is not running`);
    const task = this.requireTask(run.id, params.taskId);
    if (task.status !== "escalated" && task.status !== "failed") {
      throw new ConflictError(`Task "${task.id}" cannot be retried from status "${task.status}"`);
    }

    const byPlanned = new Map(this.persistence.listTasks(run.id).map((t) => [t.planned.id, t]));
    const depsSettled = task.planned.dependsOn.every((depId) => {
      const st = byPlanned.get(depId)?.status;
      return st === "merged" || st === "skipped";
    });
    const note = params.note?.trim() ?? "";

    this.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      planned:
        note === ""
          ? current.planned
          : { ...current.planned, brief: withRetryNote(current.planned.brief, note) },
      status: depsSettled ? "ready" : "pending",
      activeThreadId: null,
      branch: null,
      result: null,
      verdicts: [],
      reviewRound: 0,
      escalation: null,
    }));
    if (note !== "") this.postUserMessage(run.id, "all", `Retrying "${task.planned.id}": ${note}`);
    this.ensureDriver(run.id).startRunning();
    return { ok: true };
  }

  async skipTask(params: RpcParams<"teams.skipTask">): Promise<{ ok: true }> {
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

    this.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "skipped",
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
    const run = this.requireRun(params.runId);
    if (run.status !== "awaiting_final_approval") {
      throw new ConflictError(`Team run "${run.id}" is not awaiting final approval`);
    }
    const project = this.deps.store.getProject(run.projectId);
    if (project === null) throw new NotFoundError("project", run.projectId);

    const outcome = await this.integration.finishRun(run, project.path, params.action);
    this.persistence.updateRun(run.id, (current) => ({
      ...current,
      status: "completed",
      failure: null,
    }));
    await this.stopDriver(run.id);
    return outcome;
  }

  async feedback(params: RpcParams<"teams.feedback">): Promise<{ ok: true }> {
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
    const run = this.requireRun(params.runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) return { ok: true };
    await this.stopDriver(run.id);

    const now = this.persistence.clock();
    this.deps.unitOfWork.run((tx) => {
      for (const task of tx.listTeamTasks(run.id)) {
        if (TERMINAL_TASK_STATUSES.has(task.status)) continue;
        const cancelled: TeamTask = { ...task, status: "cancelled", updatedAt: now };
        const taskEvent: TeamEvent = { type: "task.upserted", task: cancelled };
        tx.putTeamTask(cancelled);
        tx.appendEvent(`team:${run.id}`, taskEvent);
      }
      const latest = tx.getTeamRun(run.id);
      if (latest !== null) {
        const cancelledRun: TeamRun = { ...latest, status: "cancelled", updatedAt: now };
        const shellEvent: ShellEvent = { type: "team.upserted", run: cancelledRun };
        const teamEvent: TeamEvent = { type: "team.upserted", run: cancelledRun };
        tx.putTeamRun(cancelledRun);
        tx.appendEvent("shell", shellEvent);
        tx.appendEvent(`team:${run.id}`, teamEvent);
      }
    });
    return { ok: true };
  }

  notifyQuotaUpdated(): void {
    for (const driver of this.drivers.values()) driver.kickScheduler();
  }

  recoverOnStartup(): void {
    for (const run of this.deps.store.listTeamRuns({ activeOnly: true })) {
      if (run.status === "planning") {
        this.ensureDriver(run.id).startPlanning();
      } else if (run.status === "integrating") {
        this.ensureDriver(run.id).startIntegration();
      } else if (run.status === "running") {
        const hadMerging = this.persistence.resetInterruptedTasks(run.id);
        this.ensureDriver(run.id).startRunning({ abortDanglingMerge: hadMerging });
      }
    }
  }

  async shutdown(): Promise<void> {
    const active = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all(active.map((driver) => driver.stop()));
    this.deps.bridge.revokeAll();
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
      runId,
      store: this.deps.store,
      persistence: this.persistence,
      threads: this.deps.threads,
      providers: this.deps.providers,
      git: this.deps.git,
      bridge: this.deps.bridge,
      integration: this.integration,
      worktreesDir: this.deps.worktreesDir,
      bridgeBaseUrl: this.bridgeBaseUrl,
      getGlobalActiveSessions: () => this.globalActiveSessions(),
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
