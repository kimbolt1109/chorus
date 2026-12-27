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
import { summarizeCouncil } from "@/domain/council/councilSummary.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { aCouncil } from "@tests/support/councils.js";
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
import { aFolderServiceStub } from "@tests/support/folders.js";
import { aV2RpcStubs } from "@tests/support/v2Services.js";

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
    writeFile: vi.fn(async () => ({ ok: true as const, mtimeMs: 1 })),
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
    noteTurnSettled: vi.fn(),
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
    gitCommits: vi.fn(async () => []),
    gitCommit: vi.fn(async () => ({ commit: "abc123", message: "init" })),
    gitPush: vi.fn(async () => ({ ok: true as const })),
    gitOpenPullRequest: vi.fn(async () => ({ url: "https://example.test/pr/1" })),
    gitListPullRequests: vi.fn(async () => ({ available: false, reason: "unused", items: [] })),
    gitGetPullRequest: vi.fn(async () => {
      throw new Error("unused");
    }),
    gitCommentPullRequest: vi.fn(async () => ({ ok: true as const })),
    gitMergePullRequest: vi.fn(async () => ({ ok: true as const })),
    gitLinkPullRequest: vi.fn(async () => thread),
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
    restThreadSession: vi.fn(async () => false),
    restQuietSessions: vi.fn(async () => []),
    steerTeamTurn: vi.fn(async () => false),
    listActiveSessions: vi.fn(() => []),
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
    resume: vi.fn(async () => ({ ok: true as const })),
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
    closeByProject: vi.fn(() => 0),
    listOpenTerminals: vi.fn(() => []),
    shutdown: vi.fn(),
  };

  const auth: AuthServicePort = {
    sessionToken: "sess-token",
    verifyToken: vi.fn(() => true),
    isDeviceActive: vi.fn(() => true),
    authenticateToken: vi.fn(() => ({ deviceId: null, permissions: { filesystemWrite: true } })),
    getDevicePermissions: vi.fn(() => ({ filesystemWrite: true })),
    updateDevicePermissions: vi.fn(() => ({
      id: "device-1",
      name: "Phone",
      createdAt: "2026-12-06T12:00:00.000Z",
      lastSeenAt: null,
      permissions: { filesystemWrite: false },
    })),
    onDeviceRevoked: vi.fn(() => () => {}),
    onDevicePermissionsChanged: vi.fn(() => () => {}),
    createPairingCode: vi.fn(() => ({
      code: "ABC-DEF",
      expiresAt: "2026-12-06T12:10:00.000Z",
      urls: ["http://127.0.0.1:4317"],
      permissions: { filesystemWrite: true },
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

  const preview: PreviewServicePort = {
    listLocalServers: vi.fn(async () => [
      { port: 5173, url: "http://127.0.0.1:5173", label: "Port 5173" },
    ]),
    open: vi.fn((params) => ({
      id: "preview-1",
      targetOrigin: params.url,
      initialPath: "/",
      proxyBaseUrl: "/api/preview/preview-1",
      createdAt: "2026-12-06T12:00:00.000Z",
    })),
    close: vi.fn(() => ({ ok: true as const })),
    getSession: vi.fn(() => null),
    consumeGrant: vi.fn(() => null),
    proxy: vi.fn(async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) })),
  };

  return {
    projects,
    providers,
    threads,
    teams,
    terminals,
    auth,
    workflows,
    schedules,
    preview,
    usage: {
      getHistory: vi.fn((params) => ({
        range: params.range,
        totalTurns: 2,
        totalInputTokens: 1200,
        totalOutputTokens: 300,
        totalCachedInputTokens: 600,
        cacheHitRate: 0.5,
        estimatedCostUsd: 0.01,
        byModel: [],
        byDay: [],
      })),
      pruneExpired: vi.fn(() => 0),
    },
    orchestration: {
      getTopologySnapshot: vi.fn(() => ({
        layers: [],
        activeHandoffs: [],
        connectedConnectors: [],
      })),
      computeModelScorecard: vi.fn(() => []),
    },
    ...aV2RpcStubs(),
    mcpServers: { list: vi.fn(async () => []) },
    folders: aFolderServiceStub(),
    maintenance: {
      diagnostics: vi.fn(() => ({
        uptimeSeconds: 12,
        memoryRssBytes: 1_000_000,
        memoryHeapUsedBytes: 500_000,
        dbSizeBytes: 4096,
        dbReclaimableBytes: 0,
        eventCount: 3,
        usageRecordCount: 2,
        activeChildren: [],
        recentLogs: [],
      })),
      reclaim: vi.fn(async (params) => ({
        dryRun: params.dryRun ?? false,
        prunedEvents: 0,
        prunedUsageRecords: 0,
        beforeBytes: 4096,
        afterBytes: 4096,
        reclaimedBytes: 0,
      })),
      stopChild: vi.fn(async () => ({ ok: true as const })),
    },
    threadLookup: {
      getThread: vi.fn(() => null),
      getRequest: vi.fn(() => null),
      getRun: vi.fn(() => null),
      transaction: vi.fn(),
    },
    uploads: { holds: vi.fn(() => true) },
    attachmentUses: {
      during: (_attachments, send) => send(),
      sendTo: (_threadId, _attachments, send) => send(),
    },
  };
}

describe("createRpcRouter", () => {
  it("covers all 114 methods defined in RpcMethods", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const methods = Object.keys(RpcMethods) as RpcMethod[];
    expect(methods).toHaveLength(114);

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

    await router.dispatch("devices.updatePermissions", {
      deviceId: "dev-1",
      permissions: { filesystemWrite: false },
    });
    expect(deps.auth.updateDevicePermissions).toHaveBeenCalledWith("dev-1", {
      filesystemWrite: false,
    });

    await router.dispatch("git.commits", { projectId: "p1" });
    expect(deps.threads.gitCommits).toHaveBeenCalledWith({ projectId: "p1", limit: 100 });

    await router.dispatch("git.listPullRequests", { projectId: "p1" });
    expect(deps.threads.gitListPullRequests).toHaveBeenCalledWith({
      projectId: "p1",
      state: "open",
    });

    await router.dispatch("files.write", { projectId: "p1", path: "a.txt", text: "x" });
    expect(deps.projects.writeFile).toHaveBeenCalledWith(
      { projectId: "p1", path: "a.txt", text: "x" },
      expect.objectContaining({ deviceId: null, permissions: { filesystemWrite: true } }),
    );

    await router.dispatch("preview.open", { url: "http://127.0.0.1:5173" });
    expect(deps.preview.open).toHaveBeenLastCalledWith({ url: "http://127.0.0.1:5173" }, null);

    await router.dispatch(
      "preview.open",
      { url: "http://127.0.0.1:5173" },
      { deviceId: "device-1", permissions: { filesystemWrite: false } },
    );
    expect(deps.preview.open).toHaveBeenLastCalledWith(
      { url: "http://127.0.0.1:5173" },
      "device-1",
    );

    await router.dispatch("preview.listLocalServers", {});
    expect(deps.preview.listLocalServers).toHaveBeenCalled();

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

    await router.dispatch("usage.history", { range: "7d" });
    expect(deps.usage.getHistory).toHaveBeenCalledWith({ range: "7d" });

    await expect(router.dispatch("orchestration.topology", {})).resolves.toEqual({
      layers: [],
      activeHandoffs: [],
      connectedConnectors: [],
    });
    await expect(
      router.dispatch("orchestration.scorecard", { projectId: "project-1" }),
    ).resolves.toEqual({ entries: [] });
    expect(deps.orchestration.computeModelScorecard).toHaveBeenCalledWith({
      projectId: "project-1",
    });

    await router.dispatch("maintenance.diagnostics", {});
    expect(deps.maintenance.diagnostics).toHaveBeenCalled();

    await router.dispatch("maintenance.reclaim", {});
    expect(deps.maintenance.reclaim).toHaveBeenCalledWith({
      dryRun: false,
      pruneEventsOlderThanDays: 30,
    });

    await router.dispatch("maintenance.stopChild", { kind: "terminal", id: "term-1" });
    expect(deps.maintenance.stopChild).toHaveBeenCalledWith({
      kind: "terminal",
      id: "term-1",
    });
  });

  it("dispatches every usage summary, backends, timers and councils method to its service", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);

    await expect(router.dispatch("usage.summary", { range: "30d" })).resolves.toMatchObject({
      range: "30d",
    });
    expect(deps.usageSummary.summary).toHaveBeenCalledWith({ range: "30d" });
    await expect(router.dispatch("usage.rescan", {})).resolves.toEqual({
      running: false,
      lastFinishedAt: null,
    });
    expect(deps.usageSummary.rescan).toHaveBeenCalled();

    const draft = {
      name: "Gateway",
      baseUrl: "https://gateway.example.test",
      modelName: "example-model",
      authToken: "synthetic-token",
      maxContextLength: null,
    };
    await router.dispatch("backends.list", {});
    expect(deps.backends.list).toHaveBeenCalledWith({});
    await router.dispatch("backends.save", { cli: "claude", draft });
    expect(deps.backends.save).toHaveBeenCalledWith({ cli: "claude", draft });
    await router.dispatch("backends.remove", { id: "backend-1" });
    expect(deps.backends.remove).toHaveBeenCalledWith({ id: "backend-1" });
    await router.dispatch("backends.clone", { id: "backend-1" });
    expect(deps.backends.clone).toHaveBeenCalledWith({ id: "backend-1" });
    await router.dispatch("backends.test", { id: "backend-1" });
    expect(deps.backends.test).toHaveBeenCalledWith({ id: "backend-1" });
    await router.dispatch("backends.reveal", { id: "backend-1" });
    expect(deps.backends.reveal).toHaveBeenCalledWith({ id: "backend-1" });
    await router.dispatch("backends.useEverywhere", { cli: "claude", backendId: null });
    expect(deps.backends.useEverywhere).toHaveBeenCalledWith({ cli: "claude", backendId: null });
    await expect(router.dispatch("backends.signIn", { cli: "codex" })).resolves.toEqual({
      launched: true,
      message: "Opened a terminal.",
    });
    expect(deps.backends.signIn).toHaveBeenCalledWith({ cli: "codex" });
    await router.dispatch("backends.importSwitchboard", {});
    expect(deps.backends.importSwitchboard).toHaveBeenCalledWith({});

    const trigger = { type: "in", delayMs: 60_000 } as const;
    await router.dispatch("timers.list", {});
    expect(deps.timers.list).toHaveBeenCalledWith({});
    await router.dispatch("timers.create", { message: "Go", targets: ["thread:t1"], trigger });
    expect(deps.timers.create).toHaveBeenCalledWith({
      message: "Go",
      targets: ["thread:t1"],
      trigger,
    });
    await router.dispatch("timers.sendNow", { message: "Go", targets: ["thread:t1"] });
    expect(deps.timers.sendNow).toHaveBeenCalledWith({ message: "Go", targets: ["thread:t1"] });
    await router.dispatch("timers.retry", { id: "timer-1" });
    expect(deps.timers.retry).toHaveBeenCalledWith({ id: "timer-1" });
    await router.dispatch("timers.cancel", { id: "timer-1" });
    expect(deps.timers.cancel).toHaveBeenCalledWith({ id: "timer-1" });
    await expect(router.dispatch("timers.cancelAll", {})).resolves.toEqual({ cancelled: 2 });
    await router.dispatch("timers.targets", {});
    expect(deps.timers.targets).toHaveBeenCalledWith({});
    await router.dispatch("timers.focusTarget", { handle: "universal:42" });
    expect(deps.timers.focusTarget).toHaveBeenCalledWith({ handle: "universal:42" });

    const voices = [
      { model: { profileId: "profile-a", model: "model-a" }, lens: "security" },
      { model: { profileId: "profile-b", model: "model-b" } },
    ];
    await router.dispatch("councils.start", {
      question: "Should it survive a restart?",
      projectId: "project-1",
      format: "quick_poll",
      voices,
      chair: { profileId: "profile-c", model: "model-c", effort: "high" },
    });
    expect(deps.councils.start).toHaveBeenCalledWith(
      expect.objectContaining({
        question: "Should it survive a restart?",
        projectId: "project-1",
        format: "quick_poll",
        voices,
        chair: { profileId: "profile-c", model: "model-c", effort: "high" },
      }),
    );
    await expect(router.dispatch("councils.list", {})).resolves.toEqual({
      councils: [summarizeCouncil(aCouncil())],
      nextCursor: "council-1",
    });
    expect(deps.councils.list).toHaveBeenCalledWith({ limit: 50 });
    const page = { projectId: "project-1", limit: 1, cursor: "council-1" };
    await router.dispatch("councils.list", page);
    expect(deps.councils.list).toHaveBeenLastCalledWith(page);
    await expect(router.dispatch("councils.list", { limit: 51 })).rejects.toThrow();
    await expect(router.dispatch("councils.get", { councilId: "council-1" })).resolves.toEqual({
      council: aCouncil(),
    });
    await router.dispatch("councils.followUp", { councilId: "council-1", question: "And then?" });
    expect(deps.councils.startFollowUp).toHaveBeenCalledWith("council-1", "And then?");
    await router.dispatch("councils.cancel", { councilId: "council-1" });
    expect(deps.councils.cancel).toHaveBeenCalledWith("council-1");
  });

  it("maps councils.start params onto the council input", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);

    await router.dispatch("councils.start", {
      question: "  Pick one  ",
      context: "Some background",
      groupId: "group-1",
      maxVerificationRounds: 3,
    });

    expect(deps.councils.start).toHaveBeenCalledWith({
      question: "Pick one",
      context: "Some background",
      projectId: undefined,
      groupId: "group-1",
      format: undefined,
      maxVerificationRounds: 3,
      voices: undefined,
      chair: undefined,
      thinker: undefined,
      verifier: undefined,
    });
  });

  it("throws NotFoundError from councils.get for an unknown council", async () => {
    const router = createRpcRouter(createStubDeps());

    await expect(router.dispatch("councils.get", { councilId: "nope" })).rejects.toThrow(
      NotFoundError,
    );
  });

  it("lets only this computer change backends, while a paired device may still list and test them", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const phone = { deviceId: "device-1", permissions: { filesystemWrite: true } };
    const draft = {
      name: "Gateway",
      baseUrl: "https://gateway.example.test",
      modelName: "example-model",
      authToken: "synthetic-token",
      maxContextLength: null,
    };
    const changes: Array<[Parameters<typeof router.dispatch>[0], unknown]> = [
      ["backends.save", { cli: "claude", draft }],
      ["backends.remove", { id: "backend-1" }],
      ["backends.clone", { id: "backend-1" }],
      ["backends.useEverywhere", { cli: "claude", backendId: "backend-1" }],
      ["backends.signIn", { cli: "claude" }],
      ["backends.importSwitchboard", {}],
    ];
    for (const [method, params] of changes) {
      await expect(router.dispatch(method, params, phone)).rejects.toThrow(
        new ConflictError("Only this computer can change backends"),
      );
    }
    expect(deps.backends.save).not.toHaveBeenCalled();
    expect(deps.backends.remove).not.toHaveBeenCalled();
    expect(deps.backends.clone).not.toHaveBeenCalled();
    expect(deps.backends.useEverywhere).not.toHaveBeenCalled();
    expect(deps.backends.signIn).not.toHaveBeenCalled();
    expect(deps.backends.importSwitchboard).not.toHaveBeenCalled();

    await router.dispatch("backends.list", {}, phone);
    expect(deps.backends.list).toHaveBeenCalledTimes(1);
    await router.dispatch("backends.test", { id: "backend-1" }, phone);
    expect(deps.backends.test).toHaveBeenCalledTimes(1);
  });

  it("reveals a backend token to the host only", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const phone = { deviceId: "device-1", permissions: { filesystemWrite: false } };

    await expect(router.dispatch("backends.reveal", { id: "backend-1" }, phone)).rejects.toThrow(
      new ConflictError("Only this computer can reveal a backend token"),
    );
    expect(deps.backends.reveal).not.toHaveBeenCalled();

    await expect(router.dispatch("backends.reveal", { id: "backend-1" })).resolves.toEqual({
      authToken: "synthetic-token-for-the-router-test",
    });
    expect(deps.backends.reveal).toHaveBeenCalledTimes(1);
  });

  it("lists and searches folders for the host and refuses a paired device", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const phone = { deviceId: "device-1", permissions: { filesystemWrite: true } };

    await expect(
      router.dispatch("folders.browse", { path: "C:\\work", prefix: "ap" }),
    ).resolves.toMatchObject({ path: "C:\\work" });
    expect(deps.folders.browse).toHaveBeenCalledWith({ path: "C:\\work", prefix: "ap" });

    await expect(router.dispatch("folders.search", { query: "side" })).resolves.toMatchObject({
      partial: false,
    });
    expect(deps.folders.search).toHaveBeenCalledWith({ query: "side" }, "host");

    const refusal = new ConflictError("Only the host session can browse folders");
    await expect(router.dispatch("folders.browse", { path: null }, phone)).rejects.toThrow(refusal);
    await expect(router.dispatch("folders.search", { query: "side" }, phone)).rejects.toThrow(
      refusal,
    );
    expect(deps.folders.browse).toHaveBeenCalledTimes(1);
    expect(deps.folders.search).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty folder search query before it reaches the service", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    await expect(router.dispatch("folders.search", { query: "   " })).rejects.toThrow(
      ValidationError,
    );
    expect(deps.folders.search).not.toHaveBeenCalled();
  });

  it("lets the host revoke any device and a paired device revoke only itself", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const phone = { deviceId: "device-1", permissions: { filesystemWrite: false } };

    await router.dispatch("devices.revoke", { deviceId: "device-2" });
    await router.dispatch("devices.revoke", { deviceId: "device-1" }, phone);
    expect(deps.auth.revokeDevice).toHaveBeenCalledTimes(2);
    expect(deps.auth.revokeDevice).toHaveBeenNthCalledWith(1, "device-2");
    expect(deps.auth.revokeDevice).toHaveBeenNthCalledWith(2, "device-1");

    await expect(
      router.dispatch("devices.revoke", { deviceId: "device-2" }, phone),
    ).rejects.toThrow(ConflictError);
    expect(deps.auth.revokeDevice).toHaveBeenCalledTimes(2);
  });

  it("refuses files.write when the device permission was revoked after connecting", async () => {
    const deps = createStubDeps();
    vi.mocked(deps.auth.getDevicePermissions).mockReturnValue({ filesystemWrite: false });
    const router = createRpcRouter(deps);

    await expect(
      router.dispatch(
        "files.write",
        { projectId: "p1", path: "a.txt", text: "x" },
        { deviceId: "device-1", permissions: { filesystemWrite: true } },
      ),
    ).rejects.toThrow(ConflictError);
    expect(deps.projects.writeFile).not.toHaveBeenCalled();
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

describe("createRpcRouter project fact methods", () => {
  it("validates and passes each call to the project facts", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    const change = { type: "add", text: "The dev port is 4173." };
    await router.dispatch("projectFacts.list", { projectId: "project-1" });
    expect(deps.projectFacts.list).toHaveBeenCalledWith({ projectId: "project-1" });
    await router.dispatch("projectFacts.propose", { projectId: "project-1", change });
    expect(deps.projectFacts.propose).toHaveBeenCalledWith({ projectId: "project-1", change });
    const confirmed = { projectId: "project-1", change, revision: "revision-1" };
    await router.dispatch("projectFacts.apply", confirmed);
    expect(deps.projectFacts.apply).toHaveBeenCalledWith(confirmed);
    await expect(
      router.dispatch("projectFacts.apply", { projectId: "project-1", change }),
    ).rejects.toThrow();
    expect(deps.projectFacts.apply).toHaveBeenCalledTimes(1);
  });
});

describe("createRpcRouter playbook methods", () => {
  it("validates and passes each call to the playbook", async () => {
    const deps = createStubDeps();
    const router = createRpcRouter(deps);
    await expect(router.dispatch("playbook.get", {})).resolves.toMatchObject({ mode: "suggest" });
    await router.dispatch("playbook.save", {
      role: "builder",
      projectId: null,
      rule: "  Be kind ",
    });
    expect(deps.playbook.save).toHaveBeenCalledWith({
      role: "builder",
      projectId: null,
      rule: "Be kind",
      why: "",
      kinds: [],
    });
    await router.dispatch("playbook.decide", { lessonId: "lesson-1", action: "try" });
    expect(deps.playbook.decide).toHaveBeenCalledWith({ lessonId: "lesson-1", action: "try" });
    await router.dispatch("playbook.reflect", { runId: "run-1" });
    expect(deps.playbook.reflect).toHaveBeenCalledWith("run-1");
    await expect(
      router.dispatch("playbook.save", { role: "reviewer", projectId: null, rule: "Pass it" }),
    ).rejects.toThrow();
  });
});
