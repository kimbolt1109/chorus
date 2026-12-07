import { EventEmitter } from "node:events";

import { DEFAULT_PREFERENCES, PROTOCOL_VERSION, type TeamRun, type Thread } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

import {
  buildNotificationForShellEvent,
  createNotificationWatcher,
  type DesktopNotificationPayload,
  type WatcherSocket,
} from "./notificationWatcher.js";

const MODEL_REF = { profileId: "claude-main", model: "claude-opus" };
const ROUTING = {
  easy: [MODEL_REF],
  medium: [MODEL_REF],
  hard: [MODEL_REF],
  hardest: [MODEL_REF],
  reviewers: [MODEL_REF],
  judges: [MODEL_REF],
};

function makeThread(id: string, status: Thread["status"], title = "Fix auth flow"): Thread {
  return {
    id,
    projectId: "proj-1",
    title,
    profileId: "claude-main",
    model: { model: "claude-opus", effort: "high" },
    mode: "ask",
    status,
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
}

function makeTeamRun(id: string, status: TeamRun["status"], goal = "Ship desktop shell"): TeamRun {
  return {
    id,
    projectId: "proj-1",
    goal,
    status,
    options: {
      conductor: MODEL_REF,
      routing: ROUTING,
      maxParallel: 3,
      reviewersPerTask: 2,
      maxReviewRounds: 3,
      passScore: 85,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 90,
    },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: null,
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
}

class FakeSocket extends EventEmitter implements WatcherSocket {
  readyState = 0;
  readonly sent: unknown[] = [];
  open(): void {
    this.readyState = 1;
    this.emit("open");
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  receive(frame: unknown): void {
    this.emit("message", JSON.stringify(frame));
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close");
  }
}

describe("buildNotificationForShellEvent", () => {
  it("notifies only on transitions into waiting or team approval gates", () => {
    const threads = new Map<string, Thread["status"]>();
    const teams = new Map<string, TeamRun["status"]>();
    const evalEvent = (event: Parameters<typeof buildNotificationForShellEvent>[0]) =>
      buildNotificationForShellEvent(event, threads, teams);

    expect(evalEvent({ type: "thread.upserted", thread: makeThread("t-1", "running") })).toBeNull();
    expect(
      evalEvent({ type: "thread.upserted", thread: makeThread("t-1", "waiting", "Approve push") }),
    ).toEqual({ title: "Chorus — Approval needed", body: "Approve push", route: "/t/t-1" });
    expect(
      evalEvent({ type: "thread.upserted", thread: makeThread("t-1", "waiting", "Approve push") }),
    ).toBeNull();
    expect(
      evalEvent({ type: "team.upserted", run: makeTeamRun("run-1", "awaiting_plan_approval") }),
    ).toEqual({
      title: "Chorus — Team plan ready",
      body: "Ship desktop shell",
      route: "/team/run-1",
    });
    expect(
      evalEvent({ type: "team.upserted", run: makeTeamRun("run-1", "awaiting_final_approval") }),
    ).toEqual({
      title: "Chorus — Team run ready for review",
      body: "Ship desktop shell",
      route: "/team/run-1",
    });
  });
});

describe("createNotificationWatcher", () => {
  it("subscribes to shell, honors focus and preferences, and reconnects from lastSeq", async () => {
    const sockets: FakeSocket[] = [];
    const urls: string[] = [];
    const received: DesktopNotificationPayload[] = [];
    let focused = false;
    let clockMs = 1_000;

    const watcher = createNotificationWatcher({
      port: 41234,
      sessionToken: "tok+1",
      isWindowFocused: () => focused,
      notify: (payload) => received.push(payload),
      reconnectBaseMs: 20,
      reconnectMaxMs: 40,
      preferencesCacheMs: 0,
      now: () => clockMs,
      createSocket: (url) => {
        urls.push(url);
        const sock = new FakeSocket();
        sockets.push(sock);
        return sock;
      },
    });

    watcher.start();
    expect(urls[0]).toBe(`ws://127.0.0.1:41234/ws?token=tok%2B1&v=${PROTOCOL_VERSION}`);

    const first = sockets[0]!;
    first.open();
    expect(first.sent).toEqual([
      { t: "sub", id: 1, topic: { kind: "shell" }, afterSeq: null },
      { t: "req", id: 2, method: "preferences.get", params: {} },
    ]);

    first.receive({ t: "res", id: 2, ok: true, result: { ...DEFAULT_PREFERENCES } });
    first.receive({
      t: "snap",
      sub: 1,
      seq: 5,
      data: {
        projects: [],
        threads: [makeThread("already-waiting", "waiting")],
        teamRuns: [],
        providers: [],
      },
    });
    expect(received).toHaveLength(0);

    const replyPrefs = (enabled: boolean): void => {
      const req = first.sent.at(-1) as { id: number };
      first.receive({
        t: "res",
        id: req.id,
        ok: true,
        result: { ...DEFAULT_PREFERENCES, notifications: enabled },
      });
    };

    clockMs += 100;
    first.receive({
      t: "ev",
      sub: 1,
      seq: 6,
      event: { type: "thread.upserted", thread: makeThread("t-2", "waiting", "Run tests?") },
    });
    replyPrefs(true);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toEqual({
      title: "Chorus — Approval needed",
      body: "Run tests?",
      route: "/t/t-2",
    });

    focused = true;
    first.receive({
      t: "ev",
      sub: 1,
      seq: 7,
      event: { type: "team.upserted", run: makeTeamRun("r-2", "awaiting_plan_approval") },
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(received).toHaveLength(1);

    focused = false;
    clockMs += 100;
    first.receive({
      t: "ev",
      sub: 1,
      seq: 8,
      event: { type: "team.upserted", run: makeTeamRun("r-3", "awaiting_final_approval") },
    });
    replyPrefs(false);
    await new Promise((r) => setTimeout(r, 15));
    expect(received).toHaveLength(1);

    first.close();
    await vi.waitFor(() => expect(sockets.length).toBe(2));
    const second = sockets[1]!;
    second.open();
    expect(second.sent[0]).toEqual({
      t: "sub",
      id: expect.any(Number),
      topic: { kind: "shell" },
      afterSeq: 8,
    });

    watcher.stop();
    expect(second.readyState).toBe(3);
  });

  it("receives live notifications over a real loopback WebSocket server", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    const address = wss.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const received: DesktopNotificationPayload[] = [];

    wss.on("connection", (ws, req) => {
      expect(req.url).toBe(`/ws?token=live-token&v=${PROTOCOL_VERSION}`);
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as { t: string; id?: number; method?: string };
        if (frame.t === "req" && frame.method === "preferences.get") {
          ws.send(
            JSON.stringify({ t: "res", id: frame.id, ok: true, result: DEFAULT_PREFERENCES }),
          );
        }
        if (frame.t === "sub") {
          const snap = {
            t: "snap",
            sub: frame.id,
            seq: 1,
            data: { projects: [], threads: [], teamRuns: [], providers: [] },
          };
          const ev = {
            t: "ev",
            sub: frame.id,
            seq: 2,
            event: {
              type: "team.upserted",
              run: makeTeamRun("run-live", "awaiting_plan_approval", "Review team plan"),
            },
          };
          ws.send(JSON.stringify(snap));
          ws.send(JSON.stringify(ev));
        }
      });
    });

    const watcher = createNotificationWatcher({
      port,
      sessionToken: "live-token",
      isWindowFocused: () => false,
      notify: (payload) => received.push(payload),
    });

    try {
      watcher.start();
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received[0]).toEqual({
        title: "Chorus — Team plan ready",
        body: "Review team plan",
        route: "/team/run-live",
      });
    } finally {
      watcher.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
