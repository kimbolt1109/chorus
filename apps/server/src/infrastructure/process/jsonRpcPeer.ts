import { ProviderError } from "@chorus/core";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import { getLogger } from "@/lib/logger.js";

type RequestId = string | number;

const INTERNAL_ERROR = -32603;

const log = getLogger("jsonRpcPeer");

export interface JsonRpcPeerOptions {
  process: CliProcess;
  /** `jsonrpcField: true` adds `"jsonrpc": "2.0"` to every outgoing frame (ACP); Codex omits it. */
  dialect: { jsonrpcField: boolean };
  requestTimeoutMs: number;
  onRequest: (method: string, params: unknown, id: RequestId) => Promise<unknown>;
  onNotification: (method: string, params: unknown) => void;
  onProtocolError?: (line: string, error: Error) => void;
}

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

interface PendingRequest {
  method: string;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Newline-delimited JSON-RPC over a CLI's stdio, in both directions. */
export class JsonRpcPeer {
  readonly closed: Promise<void>;

  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private started = false;
  private isClosed = false;
  private resolveClosed!: () => void;

  constructor(private readonly options: JsonRpcPeerOptions) {
    this.closed = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.readLines();
  }

  request<T = unknown>(
    method: string,
    params: unknown,
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.isClosed) return Promise.reject(this.closedError(method));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ProviderError({
            class: "transport_error",
            message: `request ${method} timed out after ${timeoutMs} ms`,
            retryable: true,
          }),
        );
      }, timeoutMs);
      this.pending.set(id, {
        method,
        timer,
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        this.send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  private send(frame: Record<string, unknown>): void {
    const outgoing = this.options.dialect.jsonrpcField ? { jsonrpc: "2.0", ...frame } : frame;
    this.options.process.write(JSON.stringify(outgoing));
  }

  private async readLines(): Promise<void> {
    try {
      for await (const line of this.options.process.lines) this.handleLine(line);
    } catch (error) {
      log.warn("reading the process output failed", { error });
    }
    this.close();
  }

  private close(): void {
    this.isClosed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(this.closedError(entry.method));
    }
    this.resolveClosed();
  }

  private closedError(method: string): ProviderError {
    return new ProviderError({
      class: "transport_error",
      message: `the process closed before request ${method} was answered`,
      retryable: true,
    });
  }

  private handleLine(line: string): void {
    if (line.trim() === "") return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch (error) {
      this.reportProtocolError(line, error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (!isRecord(frame)) {
      this.reportProtocolError(line, new Error("frame is not a JSON object"));
      return;
    }
    const id = frame.id;
    const hasId = typeof id === "number" || typeof id === "string";
    const method = frame.method;
    if (typeof method === "string" && hasId) {
      void this.answerRequest(method, frame.params, id);
    } else if (typeof method === "string" && !("id" in frame)) {
      this.deliverNotification(method, frame.params);
    } else if (hasId && ("result" in frame || "error" in frame)) {
      this.settleResponse(line, id, frame);
    } else {
      this.reportProtocolError(line, new Error("frame is not a request, response or notification"));
    }
  }

  private settleResponse(line: string, id: RequestId, frame: Record<string, unknown>): void {
    const entry = typeof id === "number" ? this.pending.get(id) : undefined;
    if (entry === undefined || typeof id !== "number") {
      this.reportProtocolError(line, new Error(`response to unknown request id ${String(id)}`));
      return;
    }
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if (frame.error !== undefined && frame.error !== null) {
      entry.reject(toJsonRpcError(frame.error));
    } else {
      entry.resolve(frame.result);
    }
  }

  private async answerRequest(method: string, params: unknown, id: RequestId): Promise<void> {
    let reply: Record<string, unknown>;
    try {
      const result = await this.options.onRequest(method, params, id);
      reply = { id, result: result === undefined ? null : result };
    } catch (error) {
      reply = { id, error: describeFailure(error) };
    }
    try {
      this.send(reply);
    } catch (error) {
      log.debug("could not answer a request", { method, error });
    }
  }

  private deliverNotification(method: string, params: unknown): void {
    try {
      this.options.onNotification(method, params);
    } catch (error) {
      log.error("notification handler threw", { method, error });
    }
  }

  private reportProtocolError(line: string, error: Error): void {
    try {
      this.options.onProtocolError?.(line, error);
    } catch (handlerError) {
      log.error("protocol error handler threw", { error: handlerError });
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toJsonRpcError(value: unknown): JsonRpcError {
  if (!isRecord(value)) return new JsonRpcError(INTERNAL_ERROR, "malformed error response", value);
  const code = typeof value.code === "number" ? value.code : INTERNAL_ERROR;
  const message = typeof value.message === "string" ? value.message : "unknown error";
  return new JsonRpcError(code, message, value.data);
}

function describeFailure(error: unknown): { code: number; message: string; data?: unknown } {
  if (error instanceof JsonRpcError) {
    return error.data === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, data: error.data };
  }
  return { code: INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) };
}
