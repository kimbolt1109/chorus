import type { IncomingMessage } from "node:http";

import {
  AppError,
  ClientFrameSchema,
  HEARTBEAT_INTERVAL_MS,
  PROTOCOL_VERSION,
  SUBSCRIBER_MAX_PENDING,
  type ClientFrame,
  type ServerFrame,
  type Topic,
} from "@chorus/core";
import type { RawData } from "ws";

import type { RpcCallerContext } from "@/domain/auth/authPort.js";
import type { StreamKey } from "@/domain/persistence/store.js";
import {
  outputKey,
  terminalKey,
  type LiveOutputHub,
  type LiveOutputKey,
  type LiveOutputSink,
} from "@/domain/streams/liveOutput.js";
import type { StreamFrame, StreamHub, StreamSink } from "@/domain/streams/streamHub.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { hideFrameSecrets } from "./automationSecrets.js";
import { toWireError, type RpcRouter } from "./rpcRouter.js";

const WS_READY_STATE_OPEN = 1;
const DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const OVERFLOW_SIGNAL = new Error("subscription overflow");
/** A terminal shows other folders, typed secrets and whatever a command prints. */
const TERMINAL_REFUSAL = "This device needs write access to watch terminals";

export interface WsSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string, cb?: (err?: Error) => void): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface WsSessionDeps {
  rpc: RpcRouter;
  streamHub: StreamHub;
  liveOutput: LiveOutputHub;
  /** Who opened the socket: a paired device and its permissions, or the host. */
  caller?: RpcCallerContext;
  /** Asked on every frame whether that caller may write; only the host, when this is left out. */
  mayWrite?: () => boolean;
  logger?: Logger;
  heartbeatIntervalMs?: number;
  maxPending?: number;
  maxBufferedBytes?: number;
  isAuthorized?: () => boolean;
}

export interface WsSessionHandle {
  /** Ends the terminals the caller watches when `mayWrite` no longer allows it. */
  permissionsChanged(): void;
  dispose(): void;
}

export type WsUpgradeValidation =
  { ok: true } | { ok: false; status: number; reason: string; message: string };

export function isAllowedOrigin(
  origin: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (origin === undefined) return true;
  if (origin.length === 0 || origin === "null") return false;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }

  if (LOOPBACK_HOSTS.has(parsedOrigin.hostname.toLowerCase())) {
    return true;
  }

  if (hostHeader !== undefined && hostHeader.trim().length > 0) {
    try {
      const requestOrigin = new URL(`${parsedOrigin.protocol}//${hostHeader.trim()}`);
      if (parsedOrigin.host.toLowerCase() === requestOrigin.host.toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function validateWsUpgrade(req: IncomingMessage, url: URL): WsUpgradeValidation {
  const version = url.searchParams.get("v");
  if (version !== null && version !== String(PROTOCOL_VERSION)) {
    return {
      ok: false,
      status: 426,
      reason: "Upgrade Required",
      message: `Unsupported protocol version "${version}"; expected ${PROTOCOL_VERSION}`,
    };
  }

  if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
    return {
      ok: false,
      status: 403,
      reason: "Forbidden",
      message: "Origin not allowed",
    };
  }

  return { ok: true };
}

export function attachWsSession(socket: WsSocketLike, deps: WsSessionDeps): WsSessionHandle {
  const logger = deps.logger ?? getLogger("api.wsSession");
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const maxPending = deps.maxPending ?? SUBSCRIBER_MAX_PENDING;
  const maxBufferedBytes = deps.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const isAuthorized = deps.isAuthorized ?? (() => true);
  const isHost = deps.caller === undefined || deps.caller.deviceId === null;
  const mayWrite = deps.mayWrite ?? (() => isHost);
  const subscriptions = new Map<number, () => void>();
  const watchedTerminals = new Set<number>();
  let disposed = false;

  function sendControl(frame: ServerFrame): void {
    if (disposed || socket.readyState !== WS_READY_STATE_OPEN) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      dispose();
    }
  }

  function handleRequest(id: number, method: string, params: unknown): void {
    void deps.rpc.dispatch(method, params, deps.caller).then(
      (result) => {
        if (!isAuthorized() && method !== "devices.revoke") return;
        sendControl({ t: "res", id, ok: true, result });
      },
      (error: unknown) => {
        if (!isAuthorized()) return;
        if (!(error instanceof AppError)) {
          logger.error("RPC request failed", { method, error });
        }
        sendControl({ t: "err", id, error: toWireError(error) });
      },
    );
  }

  function subscribeStream(subId: number, streamKey: StreamKey, afterSeq: number | null): void {
    let active = true;
    let pending = 0;
    let detach: () => void = () => {};

    const cleanup = (): void => {
      if (!active) return;
      active = false;
      if (subscriptions.get(subId) === cleanup) {
        subscriptions.delete(subId);
      }
      detach();
    };

    const sink: StreamSink = {
      send(frame: StreamFrame): void {
        if (!active || disposed || !isAuthorized() || socket.readyState !== WS_READY_STATE_OPEN) {
          cleanup();
          throw OVERFLOW_SIGNAL;
        }
        if (frame.kind === "end") {
          cleanup();
          sendControl({
            t: "subend",
            sub: subId,
            reason: frame.reason,
            ...(frame.message !== undefined ? { message: frame.message } : {}),
          });
          return;
        }
        if (pending >= maxPending || socket.bufferedAmount > maxBufferedBytes) {
          cleanup();
          sendControl({ t: "subend", sub: subId, reason: "overflow" });
          throw OVERFLOW_SIGNAL;
        }
        const hide = streamKey === "automation" && !mayWrite();
        const wire = mapStreamFrame(subId, hide ? hideFrameSecrets(frame) : frame);
        pending += 1;
        try {
          socket.send(JSON.stringify(wire), () => {
            pending = Math.max(0, pending - 1);
          });
        } catch {
          pending = Math.max(0, pending - 1);
          dispose();
          throw OVERFLOW_SIGNAL;
        }
      },
    };

    const unsubscribe = deps.streamHub.subscribe(streamKey, afterSeq, sink);
    detach = unsubscribe;
    if (!active || disposed) {
      unsubscribe();
      return;
    }
    subscriptions.set(subId, cleanup);
  }

  function subscribeLive(subId: number, key: LiveOutputKey): void {
    let active = true;
    let pending = 0;
    let detach: () => void = () => {};

    const cleanup = (): void => {
      if (!active) return;
      active = false;
      if (subscriptions.get(subId) === cleanup) {
        subscriptions.delete(subId);
        watchedTerminals.delete(subId);
      }
      detach();
    };

    const sink: LiveOutputSink = {
      write(mode: "replace" | "append", text: string): void {
        if (!active || disposed || !isAuthorized() || socket.readyState !== WS_READY_STATE_OPEN) {
          cleanup();
          return;
        }
        if (pending >= maxPending || socket.bufferedAmount > maxBufferedBytes) {
          cleanup();
          sendControl({ t: "subend", sub: subId, reason: "overflow" });
          return;
        }
        pending += 1;
        try {
          socket.send(
            JSON.stringify({ t: "out", sub: subId, mode, text } satisfies ServerFrame),
            () => {
              pending = Math.max(0, pending - 1);
            },
          );
        } catch {
          pending = Math.max(0, pending - 1);
          dispose();
        }
      },
      end(reason): void {
        if (!active) return;
        cleanup();
        sendControl({ t: "subend", sub: subId, reason });
      },
    };

    const unsubscribe = deps.liveOutput.subscribe(key, sink);
    detach = unsubscribe;
    if (!active || disposed) {
      unsubscribe();
      return;
    }
    subscriptions.set(subId, cleanup);
  }

  function handleSubscribe(subId: number, topic: Topic, afterSeq: number | null): void {
    subscriptions.get(subId)?.();
    switch (topic.kind) {
      case "shell":
        subscribeStream(subId, "shell", afterSeq);
        return;
      case "thread":
        subscribeStream(subId, `thread:${topic.threadId}`, afterSeq);
        return;
      case "team":
        subscribeStream(subId, `team:${topic.runId}`, afterSeq);
        return;
      case "automation":
        subscribeStream(subId, "automation", afterSeq);
        return;
      case "preferences":
        // This stream has no events to replay, so a client that comes back needs the snapshot.
        subscribeStream(subId, "preferences", null);
        return;
      case "output":
        subscribeLive(subId, outputKey(topic.threadId, topic.itemId));
        return;
      case "terminal":
        subscribeTerminal(subId, topic.terminalId);
        return;
    }
  }

  function subscribeTerminal(subId: number, terminalId: string): void {
    if (!mayWrite()) {
      refuseTerminal(subId);
      return;
    }
    subscribeLive(subId, terminalKey(terminalId));
    if (subscriptions.has(subId)) watchedTerminals.add(subId);
  }

  function refuseTerminal(subId: number): void {
    sendControl({ t: "subend", sub: subId, reason: "closed", message: TERMINAL_REFUSAL });
  }

  function permissionsChanged(): void {
    if (disposed || mayWrite()) return;
    for (const subId of [...watchedTerminals]) {
      subscriptions.get(subId)?.();
      refuseTerminal(subId);
    }
  }

  function handleFrame(frame: ClientFrame): void {
    switch (frame.t) {
      case "ping":
        sendControl({ t: "pong" });
        return;
      case "req":
        handleRequest(frame.id, frame.method, frame.params);
        return;
      case "sub":
        handleSubscribe(frame.id, frame.topic, frame.afterSeq);
        return;
      case "unsub":
        subscriptions.get(frame.id)?.();
        return;
    }
  }

  const heartbeat = setInterval(() => {
    sendControl({ t: "pong" });
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearInterval(heartbeat);
    const active = [...subscriptions.values()];
    subscriptions.clear();
    for (const cleanup of active) cleanup();
  }

  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (disposed || !isAuthorized()) return;
    if (isBinary) {
      logger.warn("Ignoring binary WebSocket frame");
      return;
    }
    const frame = parseClientFrame(data);
    if (frame === null) {
      logger.warn("Ignoring invalid WebSocket client frame");
      return;
    }
    handleFrame(frame);
  });

  socket.on("close", () => dispose());
  socket.on("error", (error: Error) => {
    logger.debug("WebSocket error", { error });
    dispose();
  });

  return { permissionsChanged, dispose };
}

function mapStreamFrame(sub: number, frame: Exclude<StreamFrame, { kind: "end" }>): ServerFrame {
  switch (frame.kind) {
    case "snapshot":
      return { t: "snap", sub, seq: frame.seq, data: frame.data };
    case "event":
      return { t: "ev", sub, seq: frame.seq, event: frame.event };
    case "sync":
      return { t: "sync", sub, seq: frame.seq };
  }
}

function parseClientFrame(data: RawData): ClientFrame | null {
  const text = rawDataToString(data);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = ClientFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}
