import {
  ConflictError,
  DEFAULT_PREFERENCES,
  NotFoundError,
  RpcMethods,
  ValidationError,
  type RpcMethod,
} from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type {
  ScheduleServicePort,
  WorkflowServicePort,
} from "@/domain/automation/automationPorts.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import {
  aHumanQuestion,
  aProject,
  aProviderEntry,
  aScheduleDelivery,
  aScheduledTask,
  aTeamRun,
  aThread,
  aWorkflow,
  aWorkflowRun,
} from "@tests/support/entities.js";

import { createRpcRouter, toWireError, type RpcRouterDeps } from "./rpcRouter.js";

function createStubDeps(): RpcRouterDeps {
  const project = aProject();
  const thread = aThread();
  const provider = aProviderEntry();
  const teamRun = aTeamRun();

  const projects: ProjectServicePort = {
    addProject: vi.fn(async () => project),
    updateProject: vi.fn(() => project),
    removeProject: vi.fn(() => ({ ok: true as const })),
    listProjects: vi.fn(() => [project]),
    resolveCwd: vi.fn(() => project.path),
    searchFiles: vi.fn(async () => [{ path: "README.md", kind: "file" as const }]),
    readFile: vi.fn(async () => ({ text: "hi", truncated: false, binary: false })),
    getPreferences: vi.fn(() => DEFAULT_PREFERENCES),
    updatePreferences: vi.fn(() => DEFAULT_PREFERENCES),
  };

  const providers: ProviderRegistryPort = {
    listEntries: vi.fn(() => [provider]),
    getEntry: vi.fn(() => provider),
    getAdapter: vi.fn(() => {
      throw new Error("unused");
    }),
    probe: vi.fn(async () => provider),
    refreshQuota: vi.fn(async () => provider),
    saveProfile: vi.fn(async () => provider),
    removeProfile: vi.fn(async () => ({ ok: true as const })),
    recordLiveQuota: vi.fn(),
    startPolling: vi.fn(),
    close: vi.fn(async () => undefined),
  };

  const threads: ThreadServicePort = {
    create: vi.fn(async () => thread),
    send: vi.fn(async () => ({ runId: "run-1" })),
    interrupt: vi.fn(async () => ({ ok: true as const })),
    respond: vi.fn(async () => ({ ok: true as const })),
    update: vi.fn(async () => thread),
    delete: vi.fn(async () => ({ ok: true as const })),
    history: vi.fn(() => ({ runs: [], items: [], requests: [], hasOlder: false })),
    fork: vi.fn(async () => thread),
    revert: vi.fn(async () => ({ ok: true as const })),
    listArchived: vi.fn(() => []),
    promoteScratch: vi.fn(async () => ({ project, thread })),
    move: vi.fn(async () => thread),
    worktreeHealth: vi.fn(async () => ({
      status: "not_worktree" as const,
      path: null,
      branch: null,
    })),
    recoverWorktree: vi.fn(async () => thread),
    reorder: vi.fn(() => ({ ok: true as const })),
    gitStatus: vi.fn(async () => ({
      isRepo: true,
      branch: "main",
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
      canOpenPullRequest: false,
    })),
    gitDiff: vi.fn(async () => ({ baseRef: "HEAD", files: [] })),
    gitCommit: vi.fn(async () => ({ commit: "abc123", message: "init" })),
    gitPush: vi.fn(async () => ({ ok: true as const })),
    gitOpenPullRequest: vi.fn(async () => ({ url: "https://example.test/pr/1" })),
    gitBranches: vi.fn(async () => ({ current: "main", branches: ["main"] })),
    createTeamThread: vi.fn(() => thread),
    runTeamTurn: vi.fn(async () => ({
      runId: "run-1",
      status: "completed" as const,
      finalText: "",
      failure: null,
      tokens: null,
    })),
    closeThreadSession: vi.fn(async () => undefined),
    recoverOnStartup: vi.fn(),
    shutdown: vi.fn(async () => undefined),
  };

  const teams: TeamServicePort = {
    create: vi.fn(async () => teamRun),
    approvePlan: vi.fn(async () => ({ ok: true as const })),
    rejectPlan: vi.fn(async () => ({ ok: true as const })),
    assign: vi.fn(async () => ({ ok: true as const })),
    retryTask: vi.fn(async () => ({ ok: true as const })),
    skipTask: vi.fn(async () => ({ ok: true as const })),
    post: vi.fn(async () => ({ ok: true as const })),
    finish: vi.fn(async () => ({ commit: "abc", url: null })),
    feedback: vi.fn(async () => ({ ok: true as const })),
    cancel: vi.fn(async () => ({ ok: true as const })),
    recoverOnStartup: vi.fn(),
    shutdown: vi.fn(async () => undefined),
  };

  const terminals: TerminalServicePort = {
    open: vi.fn(async () => ({ terminalId: "term-1" })),
    input: vi.fn(() => ({ ok: true as const })),
    resize: vi.fn(() => ({ ok: true as const })),
    close: vi.fn(() => ({ ok: true as const })),
    closeByThread: vi.fn(() => 0),
    shutdown: vi.fn(),
  };

  const auth: AuthServicePort = {
    sessionToken: "sess-token",
    verifyToken: vi.fn(() => true),
    authenticateToken: vi.fn(() => ({ deviceId: null })),
    onDeviceRevoked: vi.fn(() => () => {}),
    createPairingCode: vi.fn(() => ({
      code: "ABC-DEF",
      expiresAt: "2026-12-06T12:10:00.000Z",
      urls: ["http://127.0.0.1:4317"],
    })),
    redeemPairingCode: vi.fn(() => {
      throw new Error("unused");
    }),
    listDevices: vi.fn(() => []),
    revokeDevice: vi.fn(() => ({ ok: true as const })),
  };

  const workflows: WorkflowServicePort = {
    list: vi.fn(() => []),
    save: vi.fn(async (params) => aWorkflow(params.workflow)),
    remove: vi.fn(async () => ({ ok: true as const })),
    start: vi.fn(async () => aWorkflowRun()),
    resume: vi.fn(async () => aWorkflowRun()),
    cancel: vi.fn(async () => ({ ok: true as const })),
    answerQuestion: vi.fn(async () => aHumanQuestion()),
    findWebhookTarget: vi.fn(() => null),
    triggerByWebhook: vi.fn(async () => ({ status: "started" as const, id: "run-1" })),
    recoverOnStartup: vi.fn(),
    startTimers: vi.fn(),
    shutdown: vi.fn(async () => undefined),
  };

  const schedules: ScheduleServicePort = {
    list: vi.fn(() => []),
    save: vi.fn(async (params) => aScheduledTask(params.task)),
    remove: vi.fn(async () => ({ ok: true as const })),
    runNow: vi.fn(async () => aScheduleDelivery()),
    deliveries: vi.fn(() => []),
    findWebhookTarget: vi.fn(() => null),
    triggerByWebhook: vi.fn(async () => ({ status: "started" as const, id: "delivery-1" })),
    recoverOnStartup: vi.fn(),
    startTimers: vi.fn(),
    shutdown: vi.fn(async () => undefined),
  };

  return { projects, providers, threads, teams, terminals, auth, workflows, schedules };
}

describe("createRpcRouter", () => {
  it("covers all 61 methods defined in RpcMethods", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const methods = Object.keys(RpcMethods) as RpcMethod[];
    expect(methods).toHaveLength(61);

    // Dispatch representative methods across all 8 domain services.
    await router.dispatch("projects.add", { path: "C:/work/demo" });
    expect(deps.projects.addProject).toHaveBeenCalledWith({ path: "C:/work/demo" });

    await router.dispatch("files.search", { projectId: "p1", query: "foo", limit: 10 });
    expect(deps.projects.searchFiles).toHaveBeenCalledWith({
      projectId: "p1",
      query: "foo",
      limit: 10,
    });

    await router.dispatch("preferences.get", {});
    expect(deps.projects.getPreferences).toHaveBeenCalled();

    await router.dispatch("providers.probe", { profileId: "claude-main" });
    expect(deps.providers.probe).toHaveBeenCalledWith("claude-main");

    await router.dispatch("providers.saveProfile", {
      profile: {
        id: "claude-main",
        kind: "claude",
        label: "Claude",
        binaryPath: null,
        enabled: true,
      },
    });
    expect(deps.providers.saveProfile).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-main", lean: false, maxConcurrentSessions: 2 }),
    );

    await router.dispatch("threads.send", {
      threadId: "t1",
      text: "hello",
      attachments: [],
      delivery: "queue",
    });
    expect(deps.threads.send).toHaveBeenCalled();

    await router.dispatch("git.status", { projectId: "p1" });
    expect(deps.threads.gitStatus).toHaveBeenCalledWith({ projectId: "p1" });

    await router.dispatch("teams.cancel", { runId: "team-1" });
    expect(deps.teams.cancel).toHaveBeenCalledWith({ runId: "team-1" });

    await router.dispatch("terminals.open", { projectId: "p1", cols: 80, rows: 24 });
    expect(deps.terminals.open).toHaveBeenCalledWith({ projectId: "p1", cols: 80, rows: 24 });

    await router.dispatch("devices.createPairingCode", {});
    expect(deps.auth.createPairingCode).toHaveBeenCalled();

    await router.dispatch("devices.list", {});
    expect(deps.auth.listDevices).toHaveBeenCalled();

    await router.dispatch("devices.revoke", { deviceId: "dev-1" });
    expect(deps.auth.revokeDevice).toHaveBeenCalledWith("dev-1");

    await router.dispatch("workflows.start", { workflowId: "workflow-1" });
    expect(deps.workflows.start).toHaveBeenCalledWith({ workflowId: "workflow-1" });

    await router.dispatch("humanQueue.answer", { questionId: "question-1", answer: "Approve" });
    expect(deps.workflows.answerQuestion).toHaveBeenCalledWith({
      questionId: "question-1",
      answer: "Approve",
    });

    await router.dispatch("schedules.deliveries", {});
    expect(deps.schedules.deliveries).toHaveBeenCalledWith({ limit: 50 });

    await router.dispatch("schedules.runNow", { taskId: "task-1" });
    expect(deps.schedules.runNow).toHaveBeenCalledWith({ taskId: "task-1" });

    await router.dispatch("threads.reorder", { threadIds: ["thread-1", "thread-2"] });
    expect(deps.threads.reorder).toHaveBeenCalledWith({ threadIds: ["thread-1", "thread-2"] });

    await router.dispatch("threads.move", {
      threadId: "thread-1",
      targetProjectId: "project-2",
      keepWorktreeBranch: false,
    });
    expect(deps.threads.move).toHaveBeenCalledWith({
      threadId: "thread-1",
      targetProjectId: "project-2",
      keepWorktreeBranch: false,
    });

    await router.dispatch("threads.worktreeHealth", { threadId: "thread-1" });
    expect(deps.threads.worktreeHealth).toHaveBeenCalledWith({ threadId: "thread-1" });

    await router.dispatch("threads.recoverWorktree", {
      threadId: "thread-1",
      strategy: "recreate",
    });
    expect(deps.threads.recoverWorktree).toHaveBeenCalledWith({
      threadId: "thread-1",
      strategy: "recreate",
    });

    await router.dispatch("threads.promoteScratch", {
      threadId: "thread-1",
      name: "Promoted",
      initGit: false,
    });
    expect(deps.threads.promoteScratch).toHaveBeenCalledWith({
      threadId: "thread-1",
      name: "Promoted",
      initGit: false,
    });
  });

  it("throws NotFoundError for unknown methods and prototype properties", async () => {
    const router = createRpcRouter(createStubDeps());
    await expect(router.dispatch("does.not.exist", {})).rejects.toThrow(NotFoundError);
    await expect(router.dispatch("toString", {})).rejects.toThrow(NotFoundError);
    await expect(router.dispatch("constructor", {})).rejects.toThrow(NotFoundError);
  });

  it("validates params with Zod and throws ValidationError on invalid input", async () => {
    const router = createRpcRouter(createStubDeps());
    await expect(router.dispatch("projects.add", { path: "" })).rejects.toThrow(ValidationError);
    await expect(
      router.dispatch("terminals.open", { projectId: "p1", cols: 1, rows: 0 }),
    ).rejects.toThrow(ValidationError);
  });

  it("maps AppError subclasses cleanly and redacts unknown errors in toWireError", () => {
    expect(toWireError(new ValidationError("bad input"))).toEqual({
      code: "validation",
      message: "bad input",
    });
    expect(toWireError(new NotFoundError("Thread", "t1"))).toEqual({
      code: "not_found",
      message: 'Thread "t1" was not found',
    });
    expect(toWireError(new ConflictError("busy"))).toEqual({
      code: "conflict",
      message: "busy",
    });
    expect(toWireError(new Error("SQLITE_CORRUPT: secret stack trace"))).toEqual({
      code: "internal",
      message: "Internal server error",
    });
    expect(toWireError("raw string throw")).toEqual({
      code: "internal",
      message: "Internal server error",
    });
  });
});
