import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { ConflictError, PROTOCOL_VERSION } from "@chorus/core";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";

import type { AttachmentStorePort } from "@/domain/attachments/attachmentPort.js";
import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type { TerminalJoin } from "@/domain/auth/terminalJoin.js";
import type {
  ScheduleServicePort,
  WorkflowServicePort,
} from "@/domain/automation/automationPorts.js";
import { WebhookPolicy } from "@/domain/automation/webhookPolicy.js";
import type { CouncilServicePort } from "@/domain/council/councilPorts.js";
import type { McpHubRoutePort } from "@/domain/mcpHub/mcpHubPorts.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import type { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { StreamHub } from "@/domain/streams/streamHub.js";
import type { TeamBridgePort } from "@/domain/teams/teamPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { handleAttachmentRequest } from "./attachmentRoutes.js";
import {
  extractAuthToken,
  httpStatusForError,
  parseRequestUrl,
  PayloadTooLargeError,
  readBody,
  sendJson,
  tokenSource,
} from "./httpCodec.js";
import { handleMcpHubRequest } from "./mcpHubRoute.js";
import { handleOpenAiGatewayRequest } from "./openaiGatewayRoute.js";
import { CLOSE_GRACE_MS, followConnections } from "./openConnections.js";
import { handlePreviewRequest } from "./previewRoutes.js";
import { toWireError, type RpcRouter } from "./rpcRouter.js";
import { handleTeamMcpRequest } from "./teamMcpRoute.js";
import { handleWebhookRequest } from "./webhookRoute.js";
import { attachWsSession, validateWsUpgrade } from "./wsSession.js";

const MAX_PAIR_BODY_BYTES = 64 * 1024;
const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const DEFAULT_PAIR_RATE_LIMIT: PairRateLimitOptions = { maxAttempts: 10, windowMs: 60_000 };

const PairBodySchema = z.object({
  code: z.string().min(1),
  deviceName: z.string().min(1),
});

export type StaticAssetHandler = (
  pathname: string,
  res: ServerResponse,
  method?: "GET" | "HEAD",
) => Promise<boolean>;

export interface PairRateLimitOptions {
  maxAttempts: number;
  windowMs: number;
}

export interface HttpServerDeps {
  auth: AuthServicePort;
  /** Present on a real app: says when terminals that joined have to go. */
  terminalJoin?: Pick<TerminalJoin, "onEnded">;
  attachments: AttachmentStorePort;
  rpc: RpcRouter;
  streamHub: StreamHub;
  liveOutput: LiveOutputHub;
  teamBridge?: TeamBridgePort;
  /** Present on a real app's own listener; the hub route answers 404 when it is missing. */
  mcpHub?: McpHubRoutePort;
  /** Present on a real app; the API harnesses omit them and the hook route then answers 404. */
  workflows?: WorkflowServicePort;
  schedules?: ScheduleServicePort;
  /** Present on a real app; the preview route answers 404 when it is missing. */
  preview?: PreviewServicePort;
  /** Present on a real app; the OpenAI-compatible gateway (`/v1/*`) answers 404 when it is missing. */
  council?: CouncilServicePort;
  webhookPolicy?: WebhookPolicy;
  serveStatic?: StaticAssetHandler;
  logger?: Logger;
  heartbeatIntervalMs?: number;
  maxAttachmentBytes?: number;
  maxWsPending?: number;
  maxWsBufferedBytes?: number;
  pairRateLimit?: PairRateLimitOptions;
  closeGraceMs?: number;
  now?: () => number;
}

export interface HttpServerHandle {
  readonly server: Server;
  /** Cuts everyone off at once; only a request in flight gets a moment to end. */
  close(): Promise<void>;
}

interface ActiveWsSession {
  ws: WebSocket;
  dispose: () => void;
  permissionsChanged: () => void;
  deviceId: string | null;
  joined: boolean;
  revoked: boolean;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createHttpServer(deps: HttpServerDeps): HttpServerHandle {
  const logger = deps.logger ?? getLogger("api.httpServer");
  const maxAttachmentBytes = deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  const pairLimit = deps.pairRateLimit ?? DEFAULT_PAIR_RATE_LIMIT;
  const now = deps.now ?? (() => Date.now());
  const pairBuckets = new Map<string, RateBucket>();
  const webhookPolicy = deps.webhookPolicy ?? new WebhookPolicy(now);
  const activeSessions = new Set<ActiveWsSession>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  let closePromise: Promise<void> | null = null;
  const shutOut = (entry: ActiveWsSession, reason: string): void => {
    entry.revoked = true;
    // Allow the revocation RPC to acknowledge a device revoking its own session.
    setImmediate(() => {
      entry.dispose();
      entry.ws.close(4401, reason);
    });
  };
  const unsubscribeRevocation = deps.auth.onDeviceRevoked((deviceId) => {
    for (const entry of activeSessions) {
      if (entry.deviceId === deviceId) shutOut(entry, "device revoked");
    }
  });
  const unsubscribeJoin = deps.terminalJoin?.onEnded(() => {
    for (const entry of activeSessions) {
      if (entry.joined) shutOut(entry, "terminals may no longer join");
    }
  });
  const unsubscribePermissions = deps.auth.onDevicePermissionsChanged((deviceId) => {
    for (const entry of activeSessions) {
      if (entry.deviceId === deviceId) entry.permissionsChanged();
    }
  });

  const server = createServer((req, res) => {
    if (closePromise !== null) {
      const error = toWireError(new ConflictError("Server is shutting down"));
      sendJson(res, 503, { error }, { connection: "close" });
      return;
    }
    void handleHttpRequest(req, res).catch((error: unknown) => {
      logger.error("Unhandled HTTP error", { method: req.method, error });
      sendJson(res, httpStatusForError(error), { error: toWireError(error) });
    });
  });

  const connections = followConnections(server);

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = parseRequestUrl(req);
    if (url === null) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (url.pathname !== "/ws") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const validation = validateWsUpgrade(req, url);
    if (!validation.ok) {
      rejectUpgrade(socket, validation.status, validation.reason, validation.message);
      return;
    }

    const token = extractAuthToken(req, url);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const identity = token === null ? null : deps.auth.authenticateToken(token, tokenSource(req));
      if (identity === null) {
        ws.close(4401, "unauthorized");
        return;
      }
      const entry: ActiveWsSession = {
        ws,
        deviceId: identity.deviceId,
        joined: identity.joined === true,
        revoked: false,
        dispose: () => {},
        permissionsChanged: () => {},
      };
      const handle = attachWsSession(ws, {
        rpc: deps.rpc,
        streamHub: deps.streamHub,
        liveOutput: deps.liveOutput,
        caller: identity,
        mayWrite: () => deps.auth.getDevicePermissions(identity.deviceId).filesystemWrite,
        logger,
        heartbeatIntervalMs: deps.heartbeatIntervalMs,
        maxPending: deps.maxWsPending,
        maxBufferedBytes: deps.maxWsBufferedBytes,
        isAuthorized: () => !entry.revoked,
      });
      entry.dispose = handle.dispose;
      entry.permissionsChanged = handle.permissionsChanged;
      activeSessions.add(entry);
      const forget = (): void => {
        activeSessions.delete(entry);
      };
      ws.on("close", forget);
      ws.on("error", forget);
    });
  });

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = parseRequestUrl(req);
    if (url === null) {
      sendJson(res, 400, { error: { code: "validation", message: "Invalid request URL" } });
      return;
    }

    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
      return;
    }

    const hookHandled = await handleWebhookRequest(req, res, url, {
      workflows: deps.workflows,
      schedules: deps.schedules,
      policy: webhookPolicy,
      logger,
    });
    if (hookHandled) return;

    if (method === "POST" && url.pathname === "/api/pair") {
      await handlePair(req, res);
      return;
    }

    const attachmentHandled = await handleAttachmentRequest(req, res, url, {
      auth: deps.auth,
      attachments: deps.attachments,
      maxAttachmentBytes,
    });
    if (attachmentHandled) return;

    if (deps.preview !== undefined) {
      const previewHandled = await handlePreviewRequest(req, res, url, {
        auth: deps.auth,
        preview: deps.preview,
        audience: "main",
        logger,
      });
      if (previewHandled) return;
    }

    const mcpHandled = await handleTeamMcpRequest(req, res, url, deps.teamBridge, logger);
    if (mcpHandled) return;
    if (await handleMcpHubRequest(req, res, url, deps.mcpHub)) return;

    const gatewayHandled = await handleOpenAiGatewayRequest(req, res, url, {
      auth: deps.auth,
      council: deps.council,
      logger,
    });
    if (gatewayHandled) return;

    if ((method === "GET" || method === "HEAD") && deps.serveStatic !== undefined) {
      const served = await deps.serveStatic(url.pathname, res, method);
      if (served) return;
    }

    sendJson(res, 404, { error: { code: "not_found", message: "Not found" } });
  }

  async function handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const clientKey = req.socket?.remoteAddress ?? "unknown";
    const retryAfter = checkPairRateLimit(pairBuckets, clientKey, pairLimit, now());
    if (retryAfter !== null) {
      sendJson(
        res,
        429,
        { error: { code: "rate_limited", message: "Too many pairing attempts; try again later" } },
        { "retry-after": String(retryAfter) },
      );
      return;
    }

    let raw: Buffer;
    try {
      raw = await readBody(req, MAX_PAIR_BODY_BYTES);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendJson(
          res,
          413,
          { error: { code: "validation", message: error.message } },
          { connection: "close" },
        );
        return;
      }
      throw error;
    }

    let body: unknown;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      sendJson(res, 400, { error: { code: "validation", message: "Invalid JSON body" } });
      return;
    }

    const parsed = PairBodySchema.safeParse(body);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: { code: "validation", message: "code and deviceName are required" },
      });
      return;
    }

    try {
      const result = deps.auth.redeemPairingCode(parsed.data.code, parsed.data.deviceName);
      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, httpStatusForError(error), { error: toWireError(error) });
    }
  }

  function close(): Promise<void> {
    if (closePromise !== null) return closePromise;
    unsubscribeRevocation();
    unsubscribePermissions();
    unsubscribeJoin?.();
    closePromise = (async () => {
      for (const entry of [...activeSessions]) {
        entry.dispose();
        if (entry.ws.readyState === 1 || entry.ws.readyState === 0) {
          entry.ws.close(1001, "server shutting down");
        }
      }
      activeSessions.clear();
      wss.close();
      await connections.close(deps.closeGraceMs ?? CLOSE_GRACE_MS);
    })();
    return closePromise;
  }

  return { server, close };
}

function checkPairRateLimit(
  buckets: Map<string, RateBucket>,
  key: string,
  limit: PairRateLimitOptions,
  nowMs: number,
): number | null {
  if (buckets.size > 1000) {
    for (const [k, bucket] of buckets) {
      if (bucket.resetAt <= nowMs) buckets.delete(k);
    }
  }

  const current = buckets.get(key);
  if (current === undefined || current.resetAt <= nowMs) {
    buckets.set(key, { count: 1, resetAt: nowMs + limit.windowMs });
    return null;
  }

  if (current.count >= limit.maxAttempts) {
    return Math.max(1, Math.ceil((current.resetAt - nowMs) / 1000));
  }

  current.count += 1;
  return null;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string, message?: string): void {
  const body = `${message ?? reason}\n`;
  const response = [
    `HTTP/1.1 ${status} ${reason}`,
    "Content-Type: text/plain; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");
  socket.end(response);
}
