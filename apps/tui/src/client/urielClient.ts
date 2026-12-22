import {
  AttachmentSchema,
  OpenAiChatRequestSchema,
  OpenAiChatResponseSchema,
  OpenAiModelDescriptorSchema,
  type Attachment,
  type OpenAiChatRequest,
  type OpenAiChatResponse,
  type OpenAiModelDescriptor,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type Topic,
} from "@chorus/core";

import {
  createWsTransport,
  UrielRpcError,
  type ConnectionState,
  type TopicSubscriptionHandlers,
  type WebSocketLike,
} from "./wsTransport.js";

export type { ConnectionState, TopicSubscriptionHandlers, WebSocketLike };
export { UrielRpcError };

export interface HealthStatus {
  readonly ok: boolean;
  readonly protocol?: number;
}

export interface UrielClientOptions {
  readonly serverUrl: string;
  readonly sessionToken: string | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly heartbeatIntervalMs?: number;
  readonly requestTimeoutMs?: number;
  readonly autoReconnect?: boolean;
  readonly reconnectDelayMs?: number;
}

export interface UrielClient {
  readonly state: ConnectionState;
  onStateChange(listener: (state: ConnectionState) => void): () => void;
  connect(): Promise<void>;
  close(): void;
  request<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>;
  request<TResult = unknown>(method: string, params?: unknown): Promise<TResult>;
  subscribe<TSnap = unknown, TEvent = unknown>(
    topic: Topic,
    handlers: TopicSubscriptionHandlers<TSnap, TEvent>,
  ): () => void;
  health(): Promise<HealthStatus>;
  listOpenAiModels(): Promise<OpenAiModelDescriptor[]>;
  runFuguCompletion(request: OpenAiChatRequest): Promise<OpenAiChatResponse>;
  /** Uploads one local file and returns the attachment the server stored. */
  uploadAttachment(path: string): Promise<Attachment>;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".csv": "text/csv",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".js": "text/plain",
  ".py": "text/plain",
};

/** The content type the attachment route stores for a file name. */
export function mimeForPath(path: string): string {
  const match = /(\.[A-Za-z0-9]+)$/.exec(path);
  const extension = match?.[1]?.toLowerCase() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

export class UrielHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UrielHttpError";
  }
}

/** Builds the authenticated `/ws?token=...` WebSocket URL from the configured HTTP base URL. */
export function buildWebSocketUrl(serverUrl: string, sessionToken: string | null): string {
  const parsed = new URL(serverUrl);
  parsed.protocol = parsed.protocol === "https:" || parsed.protocol === "wss:" ? "wss:" : "ws:";
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/ws`;
  parsed.search = "";
  parsed.hash = "";
  if (sessionToken !== null && sessionToken.trim().length > 0) {
    parsed.searchParams.set("token", sessionToken.trim());
  }
  return parsed.href;
}

function buildHttpUrl(serverUrl: string, path: string): string {
  const parsed = new URL(serverUrl);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${parsed.origin}${basePath}${cleanPath}`;
}

function authHeaders(sessionToken: string | null): Record<string, string> {
  if (sessionToken === null || sessionToken.trim().length === 0) return {};
  return { authorization: `Bearer ${sessionToken.trim()}` };
}

async function readErrorPayload(response: Response): Promise<{ code: string; message: string }> {
  try {
    const body = (await response.json()) as unknown;
    if (typeof body === "object" && body !== null && "error" in body) {
      const errObj = (body as { error?: unknown }).error;
      if (typeof errObj === "object" && errObj !== null) {
        const code =
          "code" in errObj && typeof errObj.code === "string"
            ? errObj.code
            : `http_${response.status}`;
        const message =
          "message" in errObj && typeof errObj.message === "string"
            ? errObj.message
            : response.statusText || `HTTP ${response.status}`;
        return { code, message };
      }
    }
  } catch {
    // Non-JSON error bodies fall back to HTTP status text.
  }
  return {
    code: `http_${response.status}`,
    message: response.statusText || `HTTP ${response.status}`,
  };
}

/** Creates an injectable Uriel server client over Node 24 WebSocket and fetch. */
export function createUrielClient(options: UrielClientOptions): UrielClient {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const transport = createWsTransport({
    wsUrl: buildWebSocketUrl(options.serverUrl, options.sessionToken),
    createWebSocket: options.createWebSocket,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    requestTimeoutMs: options.requestTimeoutMs,
    autoReconnect: options.autoReconnect,
    reconnectDelayMs: options.reconnectDelayMs,
  });

  async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetchFn(buildHttpUrl(options.serverUrl, path), {
      ...init,
      headers: {
        ...authHeaders(options.sessionToken),
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      const err = await readErrorPayload(response);
      throw new UrielHttpError(response.status, err.code, err.message);
    }
    return (await response.json()) as unknown;
  }

  async function health(): Promise<HealthStatus> {
    const body = await requestJson("/api/health", { method: "GET" });
    if (typeof body !== "object" || body === null || !("ok" in body)) {
      throw new UrielHttpError(502, "invalid_response", "Invalid /api/health payload");
    }
    const record = body as { ok: unknown; protocol?: unknown };
    return {
      ok: Boolean(record.ok),
      ...(typeof record.protocol === "number" ? { protocol: record.protocol } : {}),
    };
  }

  async function listOpenAiModels(): Promise<OpenAiModelDescriptor[]> {
    const raw = await requestJson("/v1/models", { method: "GET" });
    const listCandidate = Array.isArray(raw)
      ? raw
      : typeof raw === "object" && raw !== null && "data" in raw && Array.isArray(raw.data)
        ? raw.data
        : null;
    if (listCandidate === null) {
      throw new UrielHttpError(502, "invalid_response", "Expected model list from /v1/models");
    }
    const models: OpenAiModelDescriptor[] = [];
    for (const item of listCandidate) {
      const parsed = OpenAiModelDescriptorSchema.safeParse(item);
      if (parsed.success) models.push(parsed.data);
    }
    return models;
  }

  async function runFuguCompletion(req: OpenAiChatRequest): Promise<OpenAiChatResponse> {
    const body = OpenAiChatRequestSchema.parse(req);
    const raw = await requestJson("/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const parsed = OpenAiChatResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new UrielHttpError(
        502,
        "invalid_response",
        `Invalid /v1/chat/completions response: ${parsed.error.message}`,
      );
    }
    return parsed.data;
  }

  async function uploadAttachment(path: string): Promise<Attachment> {
    const { readFile, stat } = await import("node:fs/promises");
    const { basename } = await import("node:path");
    const info = await stat(path);
    if (!info.isFile()) throw new UrielHttpError(400, "not_a_file", `${path} is not a file`);
    const body = await readFile(path);
    const name = basename(path);
    const response = await fetchFn(buildHttpUrl(options.serverUrl, "/api/attachments"), {
      method: "POST",
      headers: {
        ...authHeaders(options.sessionToken),
        "content-type": mimeForPath(path),
        "x-filename": encodeURIComponent(name),
      },
      body,
    });
    if (!response.ok) {
      const err = await readErrorPayload(response);
      throw new UrielHttpError(response.status, err.code, err.message);
    }
    const parsed = AttachmentSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new UrielHttpError(
        502,
        "invalid_response",
        "Attachment upload returned an invalid payload",
      );
    }
    return parsed.data;
  }

  return {
    get state() {
      return transport.state;
    },
    onStateChange: transport.onStateChange,
    connect: transport.connect,
    close: transport.close,
    request: transport.request as UrielClient["request"],
    subscribe: transport.subscribe,
    health,
    listOpenAiModels,
    runFuguCompletion,
    uploadAttachment,
  };
}
