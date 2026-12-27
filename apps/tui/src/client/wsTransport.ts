import {
  describeNoAnswer,
  HEARTBEAT_INTERVAL_MS,
  requestLimitMs,
  RpcMethods,
  ServerFrameSchema,
  type ClientFrame,
  type RpcMethod,
  type ServerFrame,
  type Topic,
} from "@chorus/core";

export type ConnectionState =
  "disconnected" | "connecting" | "open" | "reconnecting" | "unauthorized" | "closed";

export interface TopicSubscriptionHandlers<TSnap = unknown, TEvent = unknown> {
  onSnapshot(data: TSnap, seq: number): void;
  onEvent(event: TEvent, seq: number): void;
  onSync?(seq: number): void;
  onOutput?(mode: "replace" | "append", text: string): void;
  onEnd?(reason: string, message?: string): void;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: WebSocket["onerror"];
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export class UrielRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UrielRpcError";
  }
}

export interface WsTransportOptions {
  readonly wsUrl: string;
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly heartbeatIntervalMs?: number;
  /** Replaces the limit each method has of its own. */
  readonly requestTimeoutMs?: number;
  /** Tries again after a connection that had opened is lost, until it is back. */
  readonly autoReconnect?: boolean;
  /** The first pause; each further one is twice as long, up to 15 seconds. */
  readonly reconnectDelayMs?: number;
}

export interface WsTransport {
  readonly state: ConnectionState;
  onStateChange(listener: (state: ConnectionState) => void): () => void;
  connect(): Promise<void>;
  close(): void;
  request<TResult = unknown>(method: string, params?: unknown): Promise<TResult>;
  subscribe<TSnap = unknown, TEvent = unknown>(
    topic: Topic,
    handlers: TopicSubscriptionHandlers<TSnap, TEvent>,
  ): () => void;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActiveSubscription {
  id: number;
  readonly topic: Topic;
  readonly handlers: TopicSubscriptionHandlers<unknown, unknown>;
  seq: number | null;
}

const WS_OPEN = 1;
const DEFAULT_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 15_000;

function parseServerFrame(rawData: unknown): ServerFrame | null {
  if (typeof rawData !== "string") return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawData);
  } catch {
    return null;
  }
  const parsed = ServerFrameSchema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
}

/** Manages the Uriel WebSocket session, JSON-RPC correlation, and resumable subscriptions. */
export function createWsTransport(options: WsTransportOptions): WsTransport {
  const createSocket = options.createWebSocket ?? ((url: string) => new WebSocket(url));
  const heartbeatMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const autoReconnect = options.autoReconnect ?? false;
  const reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;

  const stateListeners = new Set<(state: ConnectionState) => void>();
  const pending = new Map<number, PendingRequest>();
  const subscriptions = new Map<number, ActiveSubscription>();

  let state: ConnectionState = "disconnected";
  let socket: WebSocketLike | null = null;
  let connectPromise: Promise<void> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let nextId = 1;
  let everOpened = false;
  let failedAttempts = 0;
  let closedExplicitly = false;

  function setState(next: ConnectionState): void {
    if (state === next) return;
    state = next;
    for (const listener of [...stateListeners]) {
      listener(next);
    }
  }

  function clearTimers(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function sendFrame(frame: ClientFrame): boolean {
    if (socket === null || socket.readyState !== WS_OPEN || state !== "open") return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  function sendSubscription(sub: ActiveSubscription): void {
    sendFrame({ t: "sub", id: sub.id, topic: sub.topic, afterSeq: sub.seq });
  }

  function rejectPending(error: UrielRpcError): void {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(error);
    }
  }

  function handleSubscriptionFrame(frame: Extract<ServerFrame, { sub: number }>): void {
    const sub = subscriptions.get(frame.sub);
    if (sub === undefined) return;
    const isLiveChannel = sub.topic.kind === "output" || sub.topic.kind === "terminal";
    if (sub.seq === null && !isLiveChannel && (frame.t === "ev" || frame.t === "sync")) {
      return;
    }

    switch (frame.t) {
      case "snap":
        sub.seq = frame.seq;
        sub.handlers.onSnapshot(frame.data, frame.seq);
        break;
      case "ev":
        if (sub.seq !== null && frame.seq <= sub.seq) return;
        sub.seq = frame.seq;
        sub.handlers.onEvent(frame.event, frame.seq);
        break;
      case "sync":
        sub.seq = Math.max(sub.seq ?? 0, frame.seq);
        sub.handlers.onSync?.(frame.seq);
        break;
      case "out":
        sub.handlers.onOutput?.(frame.mode, frame.text);
        break;
      case "subend":
        subscriptions.delete(frame.sub);
        if (frame.reason === "overflow") {
          sub.id = nextId++;
          sub.seq = null;
          subscriptions.set(sub.id, sub);
          sendSubscription(sub);
        } else {
          sub.handlers.onEnd?.(frame.reason, frame.message);
        }
        break;
    }
  }

  function handleServerFrame(frame: ServerFrame): void {
    if (frame.t === "res" || frame.t === "err") {
      const entry = pending.get(frame.id);
      if (entry === undefined) return;
      clearTimeout(entry.timer);
      pending.delete(frame.id);
      if (frame.t === "res") entry.resolve(frame.result);
      else entry.reject(new UrielRpcError(frame.error.code, frame.error.message));
      return;
    }
    if (frame.t !== "pong") handleSubscriptionFrame(frame);
  }

  function scheduleReconnect(): void {
    setState("reconnecting");
    const delay = Math.min(reconnectDelayMs * 2 ** failedAttempts, MAX_RECONNECT_DELAY_MS);
    failedAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closedExplicitly) void connect().catch(() => undefined);
    }, delay);
    reconnectTimer.unref?.();
  }

  /** What follows a connection that was lost or could not be made. */
  function handleLoss(error: UrielRpcError): void {
    if (error.code === "unauthorized") {
      setState("unauthorized");
      for (const [subId, sub] of subscriptions) {
        subscriptions.delete(subId);
        sub.handlers.onEnd?.("closed", error.message);
      }
    } else if (autoReconnect && everOpened) scheduleReconnect();
    else setState("disconnected");
  }

  function connect(): Promise<void> {
    if (state === "open") return Promise.resolve();
    if (connectPromise !== null) return connectPromise;

    closedExplicitly = false;
    clearTimers();
    setState(everOpened ? "reconnecting" : "connecting");

    connectPromise = new Promise<void>((resolveConnect, rejectConnect) => {
      let settled = false;
      let current: WebSocketLike;
      try {
        current = createSocket(options.wsUrl);
      } catch (error) {
        connectPromise = null;
        setState("disconnected");
        rejectConnect(
          new UrielRpcError(
            "connect_failed",
            error instanceof Error ? error.message : String(error),
          ),
        );
        return;
      }

      socket = current;
      current.onopen = () => {
        if (socket !== current || closedExplicitly) return;
        settled = true;
        everOpened = true;
        failedAttempts = 0;
        connectPromise = null;
        setState("open");
        heartbeatTimer = setInterval(() => sendFrame({ t: "ping" }), heartbeatMs);
        heartbeatTimer.unref?.();
        for (const sub of subscriptions.values()) sendSubscription(sub);
        resolveConnect();
      };
      current.onmessage = (event) => {
        if (socket !== current || closedExplicitly) return;
        const frame = parseServerFrame(event.data);
        if (frame !== null) handleServerFrame(frame);
      };
      current.onerror = () => {};
      current.onclose = (event) => {
        if (socket !== current) return;
        socket = null;
        clearTimers();
        connectPromise = null;

        const unauthorized = event?.code === 4401;
        const err = new UrielRpcError(
          unauthorized ? "unauthorized" : "disconnected",
          unauthorized ? "Unauthorized WebSocket session" : "WebSocket connection closed",
        );
        rejectPending(err);

        if (closedExplicitly) setState("closed");
        else handleLoss(err);
        if (!settled) {
          settled = true;
          rejectConnect(err);
        }
      };
    });

    return connectPromise;
  }

  function close(): void {
    closedExplicitly = true;
    clearTimers();
    connectPromise = null;
    const active = socket;
    socket = null;
    if (active !== null) {
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      try {
        active.close(1000, "client closing");
      } catch {
        // Ignore already-closed sockets.
      }
    }
    rejectPending(new UrielRpcError("closed", "Client closed"));
    for (const [subId, sub] of subscriptions) {
      subscriptions.delete(subId);
      sub.handlers.onEnd?.("closed", "Client closed");
    }
    setState("closed");
  }

  function request<TResult = unknown>(method: string, params: unknown = {}): Promise<TResult> {
    if (state !== "open" || socket === null || socket.readyState !== WS_OPEN) {
      return Promise.reject(new UrielRpcError("not_connected", "WebSocket connection is not open"));
    }

    let payloadParams = params;
    if (Object.hasOwn(RpcMethods, method)) {
      const parsed = RpcMethods[method as RpcMethod].params.safeParse(params ?? {});
      if (!parsed.success) {
        return Promise.reject(new UrielRpcError("validation", parsed.error.message));
      }
      payloadParams = parsed.data;
    }

    return new Promise<TResult>((resolveReq, rejectReq) => {
      const id = nextId++;
      const limitMs = options.requestTimeoutMs ?? requestLimitMs(method);
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new UrielRpcError("timeout", describeNoAnswer(limitMs)));
      }, limitMs);
      timer.unref?.();

      pending.set(id, {
        resolve: resolveReq as (value: unknown) => void,
        reject: rejectReq,
        timer,
      });

      if (!sendFrame({ t: "req", id, method, params: payloadParams })) {
        clearTimeout(timer);
        pending.delete(id);
        rejectReq(new UrielRpcError("send_failed", `Failed to send ${method}`));
      }
    });
  }

  function subscribe<TSnap = unknown, TEvent = unknown>(
    topic: Topic,
    handlers: TopicSubscriptionHandlers<TSnap, TEvent>,
  ): () => void {
    if (state === "closed" || state === "unauthorized") {
      handlers.onEnd?.("closed", "Client is not active");
      return () => {};
    }
    const sub: ActiveSubscription = {
      id: nextId++,
      topic,
      handlers: handlers as TopicSubscriptionHandlers<unknown, unknown>,
      seq: null,
    };
    subscriptions.set(sub.id, sub);
    if (state === "open") sendSubscription(sub);
    return () => {
      if (subscriptions.delete(sub.id)) sendFrame({ t: "unsub", id: sub.id });
    };
  }

  return {
    get state() {
      return state;
    },
    onStateChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    connect,
    close,
    request,
    subscribe,
  };
}
