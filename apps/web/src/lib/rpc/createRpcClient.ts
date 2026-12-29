import {
  describeNoAnswer,
  HEARTBEAT_INTERVAL_MS,
  requestLimitMs,
  RpcMethods,
  ServerFrameSchema,
  type ClientFrame,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ServerFrame,
  type Topic,
} from "@chorus/core";

import { log } from "@/lib/logger";

export type ConnectionState = "connecting" | "open" | "reconnecting" | "unauthorized" | "closed";

type EndReason = Exclude<Extract<ServerFrame, { t: "subend" }>["reason"], "overflow">;

export interface SubscriptionHandlers {
  snapshot(seq: number, data: unknown): void;
  event(seq: number, event: unknown): void;
  synced(seq: number): void;
  ended(reason: EndReason, message?: string): void;
  resyncing?(): void;
  output?(mode: "replace" | "append", text: string): void;
}

export interface WebSocketLike {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(): void;
}

type Timeout = ReturnType<typeof globalThis.setTimeout>;

export interface Timers {
  setTimeout(callback: () => void, ms: number): Timeout;
  clearTimeout(timeout: Timeout): void;
}

interface Options {
  url: string;
  token: string;
  createSocket?: (url: string) => WebSocketLike;
  timers?: Timers;
  random?: () => number;
}

export interface RpcClient {
  readonly state: ConnectionState;
  onStateChange(listener: (state: ConnectionState) => void): () => void;
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>;
  subscribe(topic: Topic, handlers: SubscriptionHandlers): () => void;
  setToken(token: string): void;
  close(): void;
}

export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

interface PendingCall {
  timeout: Timeout;
  resolve(result: unknown): void;
  reject(error: RpcError): void;
}

interface Subscription {
  id: number;
  topic: Topic;
  handlers: SubscriptionHandlers;
  seq: number | null;
}

const defaultTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (timeout) => globalThis.clearTimeout(timeout),
};

function socketUrl(url: string, token: string): string {
  const target = new URL("/ws", url);
  target.protocol = target.protocol === "https:" || target.protocol === "wss:" ? "wss:" : "ws:";
  target.searchParams.set("token", token);
  return target.href;
}

function parseFrame(data: unknown): ServerFrame | undefined {
  if (typeof data !== "string") {
    log("warn", "Ignoring an invalid Chorus WebSocket frame", {
      type: "unknown",
      issues: ["Expected a text frame"],
    });
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    log("warn", "Ignoring an invalid Chorus WebSocket frame", {
      type: "unknown",
      issues: ["Invalid JSON"],
    });
    return undefined;
  }
  const parsed = ServerFrameSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const type = value && typeof value === "object" && "t" in value ? value.t : undefined;
  log("warn", "Ignoring an invalid Chorus WebSocket frame", {
    type: typeof type === "string" ? type : "unknown",
    issues: parsed.error.issues.map(({ path, code, message }) => ({
      path: path.join("."),
      code,
      message,
    })),
  });
  return undefined;
}

export function createRpcClient(options: Options): RpcClient {
  let activeUrl = socketUrl(options.url, options.token);
  const openSocket = options.createSocket ?? ((address: string) => new WebSocket(address));
  const timers = options.timers ?? defaultTimers;
  const random = options.random ?? Math.random;
  const listeners = new Set<(state: ConnectionState) => void>();
  const pending = new Map<number, PendingCall>();
  const subscriptions = new Map<number, Subscription>();
  let state: ConnectionState = "connecting";
  let socket: WebSocketLike | undefined;
  let reconnect: Timeout | undefined;
  let heartbeat: Timeout | undefined;
  let watchdog: Timeout | undefined;
  let failures = 0;
  let nextId = 0;

  function setState(next: ConnectionState) {
    if (state === next) return;
    state = next;
    for (const listener of [...listeners]) listener(next);
  }

  function clear(timer: Timeout | undefined) {
    if (timer !== undefined) timers.clearTimeout(timer);
  }

  function takeCall(id: number) {
    const request = pending.get(id);
    if (request !== undefined) {
      pending.delete(id);
      clear(request.timeout);
    }
    return request;
  }

  function endSubscriptions(message: string) {
    const active = [...subscriptions.values()];
    subscriptions.clear();
    for (const { handlers } of active) handlers.ended("closed", message);
  }

  function detach(current: WebSocketLike) {
    socket = undefined;
    clear(heartbeat);
    clear(watchdog);
    heartbeat = watchdog = undefined;
    current.onopen = current.onmessage = current.onclose = null;
  }

  function scheduleReconnect() {
    setState("reconnecting");
    if (state !== "reconnecting" || reconnect !== undefined) return;
    const base = Math.min(500 * 2 ** failures++, 15_000);
    const delay = base * (0.8 + 0.4 * random());
    reconnect = timers.setTimeout(() => {
      reconnect = undefined;
      connect();
    }, delay);
  }

  function disconnected(current: WebSocketLike, code?: number) {
    if (socket !== current) return;
    detach(current);
    const unauthorized = code === 4401;
    const message = unauthorized ? "Reopen Uriel from its launcher" : "The connection dropped";
    const error = new RpcError(unauthorized ? "unauthorized" : "disconnected", message);
    for (const id of pending.keys()) takeCall(id)?.reject(error);
    if (code === undefined) current.close();
    if (unauthorized) {
      setState("unauthorized");
      endSubscriptions(message);
    } else {
      scheduleReconnect();
    }
  }

  function send(frame: ClientFrame) {
    const current = socket;
    if (current === undefined || state !== "open") return;
    try {
      current.send(JSON.stringify(frame));
    } catch {
      disconnected(current);
    }
  }

  function sendSubscription(subscription: Subscription) {
    const { id, topic, seq } = subscription;
    if (subscriptions.get(id) === subscription) send({ t: "sub", id, topic, afterSeq: seq });
  }

  function receiveSubscription(frame: Extract<ServerFrame, { sub: number }>) {
    const subscription = subscriptions.get(frame.sub);
    if (subscription === undefined) return;
    const { kind } = subscription.topic;
    // A durable stream needs a snapshot before a frame can advance its resume cursor.
    if (
      subscription.seq === null &&
      kind !== "output" &&
      kind !== "terminal" &&
      (frame.t === "ev" || frame.t === "sync")
    )
      return;
    const { handlers } = subscription;
    switch (frame.t) {
      case "snap":
        handlers.snapshot(frame.seq, frame.data);
        subscription.seq = frame.seq;
        break;
      case "ev":
        if (subscription.seq !== null && frame.seq <= subscription.seq) return;
        handlers.event(frame.seq, frame.event);
        subscription.seq = frame.seq;
        break;
      case "sync":
        handlers.synced(frame.seq);
        subscription.seq = Math.max(subscription.seq ?? 0, frame.seq);
        break;
      case "out":
        handlers.output?.(frame.mode, frame.text);
        break;
      case "subend":
        subscriptions.delete(frame.sub);
        if (frame.reason === "overflow") {
          subscription.id = nextId++;
          subscription.seq = null;
          subscriptions.set(subscription.id, subscription);
          handlers.resyncing?.();
          sendSubscription(subscription);
        } else {
          handlers.ended(frame.reason, frame.message);
        }
        break;
    }
  }

  function receive(frame: ServerFrame) {
    switch (frame.t) {
      case "res":
        takeCall(frame.id)?.resolve(frame.result);
        break;
      case "err":
        takeCall(frame.id)?.reject(new RpcError(frame.error.code, frame.error.message));
        break;
      case "pong":
        break;
      default:
        receiveSubscription(frame);
    }
  }

  function armWatchdog(current: WebSocketLike) {
    clear(watchdog);
    watchdog = timers.setTimeout(() => disconnected(current), HEARTBEAT_INTERVAL_MS * 2);
  }

  function schedulePing(current: WebSocketLike) {
    if (socket !== current) return;
    heartbeat = timers.setTimeout(() => {
      send({ t: "ping" });
      schedulePing(current);
    }, HEARTBEAT_INTERVAL_MS);
  }

  function connect() {
    let current: WebSocketLike;
    try {
      current = openSocket(activeUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = current;
    let hasValidFrame = false;
    armWatchdog(current);
    current.onopen = () => {
      if (socket !== current) return;
      const active = [...subscriptions.values()];
      armWatchdog(current);
      schedulePing(current);
      setState("open");
      active.forEach(sendSubscription);
    };
    current.onclose = (event) => disconnected(current, event.code);
    current.onmessage = (event) => {
      if (socket !== current) return;
      const frame = parseFrame(event.data);
      if (frame === undefined) return;
      if (!hasValidFrame) {
        hasValidFrame = true;
        failures = 0;
      }
      armWatchdog(current);
      receive(frame);
    };
  }

  function call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const schema = RpcMethods[method];
    const input = schema.params.safeParse(params);
    if (!input.success) return Promise.reject(new RpcError("validation", input.error.message));
    if (state !== "open") {
      return Promise.reject(new RpcError(state, "The connection is not open"));
    }
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const limitMs = requestLimitMs(method);
      const timeout = timers.setTimeout(() => {
        takeCall(id)?.reject(new RpcError("timeout", describeNoAnswer(limitMs)));
      }, limitMs);
      pending.set(id, {
        timeout,
        reject,
        resolve(value) {
          const result = schema.result.safeParse(value);
          if (result.success) resolve(result.data as RpcResult<M>);
          else reject(new RpcError("invalid_response", result.error.message));
        },
      });
      send({ t: "req", id, method, params: input.data });
    });
  }

  function subscribe(topic: Topic, handlers: SubscriptionHandlers) {
    if (state === "closed" || state === "unauthorized") {
      handlers.ended("closed");
      return () => {};
    }
    const subscription = { id: nextId++, topic, handlers, seq: null };
    subscriptions.set(subscription.id, subscription);
    sendSubscription(subscription);
    return () => {
      if (subscriptions.delete(subscription.id)) send({ t: "unsub", id: subscription.id });
    };
  }

  function setToken(token: string) {
    if (state === "closed") return;
    activeUrl = socketUrl(options.url, token);
    clear(reconnect);
    reconnect = undefined;
    failures = 0;
    if (socket !== undefined) {
      const current = socket;
      detach(current);
      current.close();
    }
    const error = new RpcError("disconnected", "Reconnecting with updated credentials");
    for (const id of pending.keys()) takeCall(id)?.reject(error);
    setState("connecting");
    connect();
  }

  function close() {
    if (state === "closed") return;
    clear(reconnect);
    reconnect = undefined;
    if (socket !== undefined) {
      const current = socket;
      detach(current);
      current.close();
    }
    const message = "The connection closed";
    for (const id of pending.keys()) takeCall(id)?.reject(new RpcError("closed", message));
    setState("closed");
    endSubscriptions(message);
    listeners.clear();
  }

  connect();
  return {
    get state() {
      return state;
    },
    onStateChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    call,
    subscribe,
    setToken,
    close,
  };
}
