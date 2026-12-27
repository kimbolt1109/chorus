import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PREFERENCES, type ServerFrame } from "@chorus/core";
import { vi } from "vitest";
import WebSocket, { type ClientOptions } from "ws";

import {
  createHttpServer,
  type HttpServerHandle,
  type PairRateLimitOptions,
} from "@/api/httpServer.js";
import { createRpcRouter, type RpcRouterDeps } from "@/api/rpcRouter.js";
import { AuthService } from "@/domain/auth/authService.js";
import type { CouncilServicePort } from "@/domain/council/councilPorts.js";
import { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { TeamBridgePort } from "@/domain/teams/teamPorts.js";
import { FileAttachmentStore } from "@/infrastructure/attachments/fileAttachmentStore.js";
import { createStaticFileHandler } from "@/infrastructure/http/staticFileHandler.js";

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
import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";
import { aV2RpcStubs } from "@tests/support/v2Services.js";

export interface ApiTestHarness {
  baseUrl: string;
  wsBaseUrl: string;
  port: number;
  sessionToken: string;
  auth: AuthService;
  rig: StreamRig;
  liveOutput: LiveOutputHub;
  rpcDeps: RpcRouterDeps;
  teamBridge: TeamBridgePort;
  http: HttpServerHandle;
  close(): Promise<void>;
}

export interface ApiTestHarnessOptions {
  heartbeatIntervalMs?: number;
  maxAttachmentBytes?: number;
  maxWsPending?: number;
  pairRateLimit?: PairRateLimitOptions;
  teamBridge?: TeamBridgePort;
  withStaticSite?: boolean;
  /** Mounts the OpenAI-compatible gateway on this council service; omitted means no gateway. */
  council?: CouncilServicePort;
}

export async function startApiTestHarness(
  options: ApiTestHarnessOptions = {},
): Promise<ApiTestHarness> {
  const tempRoot = mkdtempSync(join(tmpdir(), "chorus-api-it-"));
  const dataDir = join(tempRoot, "data");
  const staticDir = join(tempRoot, "static");

  if (options.withStaticSite ?? true) {
    mkdirSync(join(staticDir, "assets"), { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Chorus</title>", "utf8");
    writeFileSync(join(staticDir, "assets", "bundle-123.js"), "export const ok = true;", "utf8");
  }

  const rig = createStreamRig();
  const liveOutput = new LiveOutputHub();
  const sessionToken = "test-session-token-123456";
  let clockMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  let deviceSeq = 1;

  const auth = new AuthService({
    store: rig.store,
    sessionToken,
    clock: () => {
      clockMs += 1000;
      return new Date(clockMs).toISOString();
    },
    newId: () => `device-${deviceSeq++}`,
    pairingUrls: () => ["http://127.0.0.1:4317"],
  });

  const attachments = new FileAttachmentStore({
    dataDir,
    maxBytes: options.maxAttachmentBytes,
  });

  const project = aProject();
  const thread = aThread();
  const provider = aProviderEntry();
  const teamRun = aTeamRun();

  const rpcDeps: RpcRouterDeps = {
    projects: {
      addProject: vi.fn(async (params) => ({ ...project, path: params.path })),
      updateProject: vi.fn(() => project),
      removeProject: vi.fn(() => ({ ok: true as const })),
      listProjects: vi.fn(() => [project]),
      resolveCwd: vi.fn(() => project.path),
      searchFiles: vi.fn(async () => []),
      readFile: vi.fn(async () => ({ text: "", truncated: false, binary: false })),
      writeFile: vi.fn(async () => ({ ok: true as const, mtimeMs: 1 })),
      getPreferences: vi.fn(() => DEFAULT_PREFERENCES),
      updatePreferences: vi.fn(() => DEFAULT_PREFERENCES),
    },
    providers: {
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
    },
    threads: {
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
      gitCommit: vi.fn(async () => ({ commit: "abc", message: "msg" })),
      gitPush: vi.fn(async () => ({ ok: true as const })),
      gitOpenPullRequest: vi.fn(async () => ({ url: "https://example.test/pr/1" })),
      gitListPullRequests: vi.fn(async () => ({
        available: false,
        reason: "unused",
        items: [],
      })),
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
    },
    teams: {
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
    },
    terminals: {
      open: vi.fn(async () => ({ terminalId: "term-1" })),
      input: vi.fn(() => ({ ok: true as const })),
      resize: vi.fn(() => ({ ok: true as const })),
      close: vi.fn(() => ({ ok: true as const })),
      closeByThread: vi.fn(() => 0),
      closeByProject: vi.fn(() => 0),
      listOpenTerminals: vi.fn(() => []),
      shutdown: vi.fn(),
    },
    workflows: {
      list: vi.fn(() => []),
      save: vi.fn(async (params) => aWorkflow(params.workflow)),
      remove: vi.fn(async () => ({ ok: true as const })),
      start: vi.fn(async () => aWorkflowRun()),
      resume: vi.fn(async () => aWorkflowRun()),
      cancel: vi.fn(async () => ({ ok: true as const })),
      answerQuestion: vi.fn(async () => aHumanQuestion()),
      findWebhookTarget: vi.fn(() => null),
      triggerByWebhook: vi.fn(async () => ({ status: "started" as const, id: "workflow-run-1" })),
      recoverOnStartup: vi.fn(),
      startTimers: vi.fn(),
      shutdown: vi.fn(async () => undefined),
    },
    schedules: {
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
    },
    auth,
    threadLookup: rig.store,
    uploads: attachments,
    attachmentUses: {
      during: (_attachments, send) => send(),
      sendTo: (_threadId, _attachments, send) => send(),
    },
    usage: {
      getHistory: vi.fn((params) => ({
        range: params.range,
        totalTurns: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCachedInputTokens: 0,
        cacheHitRate: 0,
        estimatedCostUsd: 0,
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
        uptimeSeconds: 0,
        memoryRssBytes: 0,
        memoryHeapUsedBytes: 0,
        dbSizeBytes: 0,
        dbReclaimableBytes: 0,
        eventCount: 0,
        usageRecordCount: 0,
        activeChildren: [],
        recentLogs: [],
      })),
      reclaim: vi.fn(async (params) => ({
        dryRun: params.dryRun,
        prunedEvents: 0,
        prunedUsageRecords: 0,
        beforeBytes: 0,
        afterBytes: 0,
        reclaimedBytes: 0,
      })),
      stopChild: vi.fn(async () => ({ ok: true as const })),
    },
    preview: {
      listLocalServers: vi.fn(async () => []),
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
    },
  };

  const teamBridge: TeamBridgePort = options.teamBridge ?? {
    isValidToken: vi.fn((token: string) => token === "team-agent-secret"),
    listTools: vi.fn(() => [
      {
        name: "team_post",
        description: "Post a message to the team board",
        inputSchema: {
          type: "object",
          properties: { to: { type: "string" }, text: { type: "string" } },
          required: ["to", "text"],
        },
      },
    ]),
    handleToolCall: vi.fn(async (token, name, args) => ({
      content: [{ type: "text" as const, text: JSON.stringify({ token, name, args }) }],
    })),
  };

  const { logger } = recordingLogger();
  const http = createHttpServer({
    auth,
    attachments,
    rpc: createRpcRouter(rpcDeps),
    streamHub: rig.hub,
    liveOutput,
    teamBridge,
    council: options.council,
    serveStatic: (options.withStaticSite ?? true) ? createStaticFileHandler(staticDir) : undefined,
    logger,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? 60_000,
    maxAttachmentBytes: options.maxAttachmentBytes,
    maxWsPending: options.maxWsPending,
    pairRateLimit: options.pairRateLimit,
  });

  await new Promise<void>((resolve) => {
    http.server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = http.server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    wsBaseUrl: `ws://127.0.0.1:${port}`,
    port,
    sessionToken,
    auth,
    rig,
    liveOutput,
    rpcDeps,
    teamBridge,
    http,
    async close() {
      await http.close();
      liveOutput.shutdown();
      rig.store.close();
      rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}

export interface TestWsClient {
  ws: WebSocket;
  send(frame: unknown): void;
  nextFrame(timeoutMs?: number): Promise<ServerFrame>;
  waitForClose(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
}

export async function openWsClient(url: string, options?: ClientOptions): Promise<TestWsClient> {
  const ws = new WebSocket(url, options);
  const queue: ServerFrame[] = [];
  const waiters: Array<(frame: ServerFrame) => void> = [];

  ws.on("message", (data) => {
    const frame = JSON.parse(data.toString("utf8")) as ServerFrame;
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter(frame);
    else queue.push(frame);
  });

  const closedPromise = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
  });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", (error) => reject(error));
  });

  return {
    ws,
    send(frame: unknown) {
      ws.send(JSON.stringify(frame));
    },
    nextFrame(timeoutMs = 3_000): Promise<ServerFrame> {
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.indexOf(onFrame);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`Timed out waiting for WebSocket frame after ${timeoutMs}ms`));
        }, timeoutMs);
        const onFrame = (frame: ServerFrame): void => {
          clearTimeout(timer);
          resolve(frame);
        };
        waiters.push(onFrame);
      });
    },
    waitForClose(timeoutMs = 3_000): Promise<{ code: number; reason: string }> {
      return Promise.race([
        closedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs),
        ),
      ]);
    },
    async close() {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      await closedPromise;
    },
  };
}

export function expectUpgradeRejected(url: string, options?: ClientOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    ws.once("unexpected-response", (_req, res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      ws.terminate();
      resolve(status);
    });
    ws.once("open", () => {
      ws.close();
      reject(new Error("Expected WebSocket upgrade to be rejected, but it opened"));
    });
    ws.once("error", () => {
      // 'unexpected-response' handles the rejection status.
    });
  });
}
