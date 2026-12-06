import {
  DEFAULT_PREFERENCES,
  PreferencesSchema,
  PROTOCOL_VERSION,
  ServerFrameSchema,
  ShellEventSchema,
  ShellSnapshotSchema,
  type ClientFrame,
  type ShellEvent,
  type TeamRunStatus,
  type ThreadStatus,
} from "@chorus/core";
import WebSocket, { type RawData } from "ws";

const WS_OPEN = 1;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 10_000;
const DEFAULT_PREFS_REFRESH_MS = 30_000;
const DEFAULT_PREFS_CACHE_MS = 2_000;
const PREFS_RPC_TIMEOUT_MS = 1_000;

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  route: string;
}

export interface WatcherSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: RawData) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface NotificationWatcherOptions {
  port: number;
  sessionToken: string;
  isWindowFocused: () => boolean;
  notify: (payload: DesktopNotificationPayload) => void;
  createSocket?: (url: string) => WatcherSocket;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  preferencesRefreshMs?: number;
  preferencesCacheMs?: number;
  now?: () => number;
}

export interface NotificationWatcher {
  start(): void;
  stop(): void;
}

function teamApprovalTitle(status: TeamRunStatus): string | null {
  if (status === "awaiting_plan_approval") return "Chorus — Team plan ready";
  if (status === "awaiting_final_approval") return "Chorus — Team run ready for review";
  return null;
}

export function buildNotificationForShellEvent(
  event: ShellEvent,
  threadStatuses: Map<string, ThreadStatus>,
  teamStatuses: Map<string, TeamRunStatus>,
): DesktopNotificationPayload | null {
  if (event.type === "thread.upserted") {
    const previous = threadStatuses.get(event.thread.id);
    threadStatuses.set(event.thread.id, event.thread.status);
    if (event.thread.status !== "waiting" || previous === "waiting") return null;
    const title = event.thread.title.trim();
    return {
      title: "Chorus — Approval needed",
      body: title.length > 0 ? title : "A thread is waiting for your input.",
      route: `/t/${encodeURIComponent(event.thread.id)}`,
    };
  }
  if (event.type === "thread.removed") {
    threadStatuses.delete(event.threadId);
    return null;
  }
  if (event.type === "team.upserted") {
    const previous = teamStatuses.get(event.run.id);
    teamStatuses.set(event.run.id, event.run.status);
    const title = previous === event.run.status ? null : teamApprovalTitle(event.run.status);
    if (title === null) return null;
    return {
      title,
      body: event.run.goal.trim(),
      route: `/team/${encodeURIComponent(event.run.id)}`,
    };
  }
  if (event.type === "team.removed") teamStatuses.delete(event.runId);
  return null;
}

export function createNotificationWatcher(
  options: NotificationWatcherOptions,
): NotificationWatcher {
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));
  const reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const preferencesRefreshMs = options.preferencesRefreshMs ?? DEFAULT_PREFS_REFRESH_MS;
  const preferencesCacheMs = options.preferencesCacheMs ?? DEFAULT_PREFS_CACHE_MS;
  const now = options.now ?? (() => Date.now());
  const wsUrl = `ws://127.0.0.1:${options.port}/ws?token=${encodeURIComponent(options.sessionToken)}&v=${PROTOCOL_VERSION}`;

  const threadStatuses = new Map<string, ThreadStatus>();
  const teamStatuses = new Map<string, TeamRunStatus>();
  const pendingPrefs = new Map<number, (enabled: boolean) => void>();

  let socket: WatcherSocket | null = null;
  let stopped = true;
  let shellSubId = 0;
  let nextFrameId = 1;
  let lastSeq: number | null = null;
  let backoffMs = reconnectBaseMs;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let prefsRefreshTimer: ReturnType<typeof setInterval> | null = null;
  let notificationsEnabled = DEFAULT_PREFERENCES.notifications;
  let hasFetchedPreferences = false;
  let preferencesFetchedAt = 0;
  let inFlightPrefs: Promise<boolean> | null = null;

  function sendFrame(frame: ClientFrame): boolean {
    if (socket === null || socket.readyState !== WS_OPEN) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  function subscribeShell(): void {
    shellSubId = nextFrameId++;
    sendFrame({ t: "sub", id: shellSubId, topic: { kind: "shell" }, afterSeq: lastSeq });
  }

  function fetchPreferences(): Promise<boolean> {
    if (inFlightPrefs !== null) return inFlightPrefs;
    if (socket === null || socket.readyState !== WS_OPEN) {
      return Promise.resolve(notificationsEnabled);
    }
    const reqId = nextFrameId++;
    inFlightPrefs = new Promise<boolean>((resolvePrefs) => {
      const done = (enabled: boolean): void => {
        clearTimeout(timer);
        pendingPrefs.delete(reqId);
        resolvePrefs(enabled);
      };
      const timer = setTimeout(() => done(notificationsEnabled), PREFS_RPC_TIMEOUT_MS);
      timer.unref?.();
      pendingPrefs.set(reqId, done);
      if (!sendFrame({ t: "req", id: reqId, method: "preferences.get", params: {} })) {
        done(notificationsEnabled);
      }
    }).finally(() => {
      inFlightPrefs = null;
    });
    return inFlightPrefs;
  }

  async function maybeNotify(payload: DesktopNotificationPayload): Promise<void> {
    if (stopped || options.isWindowFocused()) return;
    const stale = !hasFetchedPreferences || now() - preferencesFetchedAt > preferencesCacheMs;
    const enabled = stale ? await fetchPreferences() : notificationsEnabled;
    if (!stopped && enabled && !options.isWindowFocused()) options.notify(payload);
  }

  function handleMessage(raw: RawData): void {
    const parsedFrame = ServerFrameSchema.safeParse(parseJson(raw));
    if (!parsedFrame.success) return;
    const frame = parsedFrame.data;
    if (frame.t === "res" || frame.t === "err") {
      const resolver = pendingPrefs.get(frame.id);
      if (resolver === undefined) return;
      if (frame.t === "res") {
        const prefs = PreferencesSchema.safeParse(frame.result);
        if (prefs.success) {
          notificationsEnabled = prefs.data.notifications;
          hasFetchedPreferences = true;
          preferencesFetchedAt = now();
        }
      }
      resolver(notificationsEnabled);
      return;
    }
    if (frame.t === "snap" && frame.sub === shellSubId) {
      backoffMs = reconnectBaseMs;
      lastSeq = frame.seq;
      const snapshot = ShellSnapshotSchema.safeParse(frame.data);
      if (!snapshot.success) return;
      threadStatuses.clear();
      teamStatuses.clear();
      snapshot.data.threads.forEach((t) => threadStatuses.set(t.id, t.status));
      snapshot.data.teamRuns.forEach((r) => teamStatuses.set(r.id, r.status));
    } else if (frame.t === "sync" && frame.sub === shellSubId) {
      backoffMs = reconnectBaseMs;
      lastSeq = frame.seq;
    } else if (frame.t === "ev" && frame.sub === shellSubId) {
      lastSeq = frame.seq;
      const ev = ShellEventSchema.safeParse(frame.event);
      if (!ev.success) return;
      const payload = buildNotificationForShellEvent(ev.data, threadStatuses, teamStatuses);
      if (payload !== null) void maybeNotify(payload);
    } else if (frame.t === "subend" && frame.sub === shellSubId && !stopped) {
      lastSeq = null;
      subscribeShell();
    }
  }

  const flushPendingPreferences = (): void => {
    for (const resolvePrefs of [...pendingPrefs.values()]) resolvePrefs(notificationsEnabled);
  };
  const stopPrefsTimer = (): void => {
    if (prefsRefreshTimer !== null) clearInterval(prefsRefreshTimer);
    prefsRefreshTimer = null;
  };
  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer !== null) return;
    const waitMs = backoffMs;
    backoffMs = Math.min(reconnectMaxMs, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) connect();
    }, waitMs);
    reconnectTimer.unref?.();
  };

  function connect(): void {
    if (stopped) return;
    const ws = createSocket(wsUrl);
    socket = ws;
    ws.on("open", () => {
      if (stopped || socket !== ws) return;
      subscribeShell();
      void fetchPreferences();
      stopPrefsTimer();
      prefsRefreshTimer = setInterval(() => {
        if (!stopped && socket === ws) void fetchPreferences();
      }, preferencesRefreshMs);
      prefsRefreshTimer.unref?.();
    });
    ws.on("message", (data: RawData) => {
      if (!stopped && socket === ws) handleMessage(data);
    });
    ws.on("close", () => {
      if (socket === ws) socket = null;
      stopPrefsTimer();
      flushPendingPreferences();
      scheduleReconnect();
    });
    ws.on("error", () => {});
  }

  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      backoffMs = reconnectBaseMs;
      connect();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      stopPrefsTimer();
      flushPendingPreferences();
      const active = socket;
      socket = null;
      try {
        active?.close(1000, "desktop stopping");
      } catch {
        // Ignore already closed socket.
      }
    },
  };
}

function parseJson(raw: RawData): unknown {
  const text =
    typeof raw === "string"
      ? raw
      : Buffer.isBuffer(raw)
        ? raw.toString("utf8")
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString("utf8")
          : Buffer.from(raw).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
