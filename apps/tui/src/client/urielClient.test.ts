import type { OpenAiChatResponse } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildWebSocketUrl,
  createUrielClient,
  UrielHttpError,
  UrielRpcError,
  type WebSocketLike,
} from "./urielClient.js";

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: WebSocket["onerror"] = null;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" } as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }

  emitClose(code = 1006, reason = "dropped"): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

describe("buildWebSocketUrl", () => {
  it("converts http/https to ws/wss and appends token query param", () => {
    expect(buildWebSocketUrl("http://127.0.0.1:4317", "tok-1")).toBe(
      "ws://127.0.0.1:4317/ws?token=tok-1",
    );
    expect(buildWebSocketUrl("https://uriel.example/sub/", null)).toBe(
      "wss://uriel.example/sub/ws",
    );
  });
});

describe("createUrielClient WebSocket RPC and subscriptions", () => {
  it("connects to /ws?token=... and resolves JSON-RPC requests", async () => {
    const socket = new FakeSocket();
    const createWebSocket = vi.fn(() => socket);
    const client = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: "secret-abc",
      createWebSocket,
    });

    const connectTask = client.connect();
    expect(createWebSocket).toHaveBeenCalledWith("ws://127.0.0.1:4317/ws?token=secret-abc");
    socket.emitOpen();
    await connectTask;
    expect(client.state).toBe("open");

    const reqPromise = client.request("threads.respond", {
      threadId: "t-1",
      requestId: "r-1",
      decision: { type: "decline" },
    });
    const sentFrame = JSON.parse(socket.sent[0] ?? "{}") as {
      t: string;
      id: number;
      method: string;
    };
    expect(sentFrame.t).toBe("req");
    expect(sentFrame.method).toBe("threads.respond");

    socket.emitMessage({ t: "res", id: sentFrame.id, ok: true, result: { ok: true } });
    await expect(reqPromise).resolves.toEqual({ ok: true });
    client.close();
  });

  it("waits for a slow commit, and then says that it may still be running", async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeSocket();
      const client = createUrielClient({
        serverUrl: "http://127.0.0.1:4317",
        sessionToken: "ok",
        createWebSocket: () => socket,
      });
      const connected = client.connect();
      socket.emitOpen();
      await connected;

      const outcomes: string[] = [];
      const note = (name: string) => (error: UrielRpcError) => {
        outcomes.push(`${name}, ${error.code}: ${error.message}`);
      };
      client.request("git.commit", { projectId: "p1" }).catch(note("commit"));
      client.request("threads.interrupt", { threadId: "t1" }).catch(note("stop"));
      const hint = "Uriel may still be working on this, so check before you try again.";
      await vi.advanceTimersByTimeAsync(175_000);
      expect(outcomes).toEqual([`stop, timeout: No answer after 30 seconds. ${hint}`]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(outcomes.at(-1)).toBe(`commit, timeout: No answer after 3 minutes. ${hint}`);
      client.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects RPC requests on server err frame and unauthorized close", async () => {
    const socket = new FakeSocket();
    const client = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: "bad",
      createWebSocket: () => socket,
    });

    const connectTask = client.connect();
    socket.emitClose(4401, "unauthorized");
    await expect(connectTask).rejects.toBeInstanceOf(UrielRpcError);
    expect(client.state).toBe("unauthorized");

    const socket2 = new FakeSocket();
    const client2 = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: "ok",
      createWebSocket: () => socket2,
    });
    const p2 = client2.connect();
    socket2.emitOpen();
    await p2;

    const failed = client2.request("threads.interrupt", { threadId: "missing" });
    const req = JSON.parse(socket2.sent[0] ?? "{}") as { id: number };
    socket2.emitMessage({
      t: "err",
      id: req.id,
      error: { code: "not_found", message: "Thread missing" },
    });
    await expect(failed).rejects.toThrow("Thread missing");
    client2.close();
  });

  it("handles shell, thread, and team subscriptions with deduplicated seq and unsubscribe", async () => {
    const socket = new FakeSocket();
    const client = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: null,
      createWebSocket: () => socket,
    });
    const p = client.connect();
    socket.emitOpen();
    await p;

    const snapshots: unknown[] = [];
    const events: unknown[] = [];
    const synced: number[] = [];

    const unsubShell = client.subscribe(
      { kind: "shell" },
      {
        onSnapshot: (data) => snapshots.push(data),
        onEvent: (event) => events.push(event),
        onSync: (seq) => synced.push(seq),
      },
    );
    const subFrame = JSON.parse(socket.sent[0] ?? "{}") as {
      t: string;
      id: number;
      topic: { kind: string };
    };
    expect(subFrame.t).toBe("sub");
    expect(subFrame.topic).toEqual({ kind: "shell" });

    // Events before snapshot are ignored.
    socket.emitMessage({ t: "ev", sub: subFrame.id, seq: 1, event: { type: "ignored" } });
    expect(events).toHaveLength(0);

    socket.emitMessage({ t: "snap", sub: subFrame.id, seq: 5, data: { threads: [] } });
    socket.emitMessage({ t: "ev", sub: subFrame.id, seq: 5, event: { type: "duplicate" } });
    socket.emitMessage({ t: "ev", sub: subFrame.id, seq: 6, event: { type: "thread.upserted" } });
    socket.emitMessage({ t: "sync", sub: subFrame.id, seq: 6 });

    expect(snapshots).toEqual([{ threads: [] }]);
    expect(events).toEqual([{ type: "thread.upserted" }]);
    expect(synced).toEqual([6]);

    unsubShell();
    const unsubFrame = JSON.parse(socket.sent[1] ?? "{}") as { t: string; id: number };
    expect(unsubFrame).toEqual({ t: "unsub", id: subFrame.id });

    // Overflow triggers transparent resubscribe with afterSeq: null.
    const unsubTeam = client.subscribe(
      { kind: "team", runId: "run-1" },
      {
        onSnapshot: () => {},
        onEvent: () => {},
      },
    );
    const teamSub = JSON.parse(socket.sent[2] ?? "{}") as { id: number };
    socket.emitMessage({ t: "subend", sub: teamSub.id, reason: "overflow" });
    const resub = JSON.parse(socket.sent[3] ?? "{}") as {
      t: string;
      afterSeq: number | null;
      topic: unknown;
    };
    expect(resub.t).toBe("sub");
    expect(resub.afterSeq).toBeNull();
    expect(resub.topic).toEqual({ kind: "team", runId: "run-1" });

    unsubTeam();
    client.close();
  });
});

describe("a dropped connection", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function connectable() {
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    const client = createUrielClient({
      serverUrl: "http://10.0.0.5:4317",
      sessionToken: "tok",
      autoReconnect: true,
      createWebSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    client.onStateChange((state) => states.push(state));
    const last = () => sockets.at(-1) as FakeSocket;
    return { client, sockets, states, last };
  }

  async function opened() {
    const rig = connectable();
    const connecting = rig.client.connect();
    rig.last().emitOpen();
    await connecting;
    return rig;
  }

  const ignore = { onSnapshot: () => {}, onEvent: () => {} };

  it("is tried again with growing pauses until it opens, and every subscription is sent again", async () => {
    const { client, sockets, states, last } = await opened();
    client.subscribe({ kind: "shell" }, ignore);
    client.subscribe({ kind: "thread", threadId: "t-1" }, ignore);
    last().emitMessage({ t: "snap", sub: 1, seq: 7, data: {} });

    last().emitClose();
    for (const pauseMs of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]) {
      const before = sockets.length;
      await vi.advanceTimersByTimeAsync(pauseMs - 1);
      expect(sockets).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(before + 1);
      last().emitClose();
      expect(client.state).toBe("reconnecting");
    }
    await vi.advanceTimersByTimeAsync(15_000);
    last().emitOpen();

    expect(client.state).toBe("open");
    expect(states).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(last().sent.map((frame) => JSON.parse(frame) as unknown)).toEqual([
      { t: "sub", id: 1, topic: { kind: "shell" }, afterSeq: 7 },
      { t: "sub", id: 2, topic: { kind: "thread", threadId: "t-1" }, afterSeq: null },
    ]);

    // The next outage starts with a short pause again.
    const before = sockets.length;
    last().emitClose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(before + 1);
    client.close();
  });

  it("is not tried again after an explicit close", async () => {
    const { client, sockets, last } = await opened();
    last().emitClose();
    await vi.advanceTimersByTimeAsync(1_000);
    last().emitClose();
    client.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(2);
    expect(client.state).toBe("closed");
  });

  it("is not tried again once the server refuses the token", async () => {
    const { client, sockets, last } = await opened();
    const onEnd = vi.fn();
    client.subscribe({ kind: "shell" }, { ...ignore, onEnd });
    last().emitClose();
    await vi.advanceTimersByTimeAsync(1_000);
    last().emitClose(4401, "unauthorized");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(2);
    expect(client.state).toBe("unauthorized");
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it("still fails at once when it never opened", async () => {
    const { client, sockets, last } = connectable();
    const connecting = client.connect();
    last().emitClose();
    await expect(connecting).rejects.toBeInstanceOf(UrielRpcError);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
    expect(client.state).toBe("disconnected");
  });
});

describe("createUrielClient HTTP helpers", () => {
  it("calls /api/health, /v1/models, and /v1/chat/completions with bearer auth", async () => {
    const completion: OpenAiChatResponse = {
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 1700000000,
      model: "uriel/fugu",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Use WAL mode." },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      uriel_meta: {
        councilId: "c-1",
        format: "fugu",
        agreement: "unanimous",
        confidence: "high",
        voicesParticipated: 3,
        verificationPassed: true,
      },
    };

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer tok-99");
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify({ ok: true, protocol: 1 }), { status: 200 });
      }
      if (url.endsWith("/v1/models")) {
        return new Response(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "uriel/fugu",
                object: "model",
                created: 1700000000,
                owned_by: "uriel",
                description: "Sakana Fugu multi-agent synthesis",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/chat/completions")) {
        return new Response(JSON.stringify(completion), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "not_found", message: "missing" } }), {
        status: 404,
      });
    });

    const client = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: "tok-99",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await expect(client.health()).resolves.toEqual({ ok: true, protocol: 1 });
    await expect(client.listOpenAiModels()).resolves.toHaveLength(1);
    const result = await client.runFuguCompletion({
      model: "uriel/fugu",
      messages: [{ role: "user", content: "SQLite WAL?" }],
      stream: false,
    });
    expect(result.uriel_meta?.agreement).toBe("unanimous");
    expect(result.choices[0]?.message.content).toBe("Use WAL mode.");
  });

  it("throws UrielHttpError on non-2xx responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: "unauthorized", message: "Bad token" } }), {
          status: 401,
          statusText: "Unauthorized",
        }),
    );

    const client = createUrielClient({
      serverUrl: "http://127.0.0.1:4317",
      sessionToken: null,
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await expect(client.health()).rejects.toMatchObject({
      name: "UrielHttpError",
      status: 401,
      code: "unauthorized",
      message: "Bad token",
    } satisfies Partial<UrielHttpError>);
  });
});
