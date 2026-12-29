import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";

import {
  DEFAULT_PREFERENCES,
  PROTOCOL_VERSION,
  ValidationError,
  type ServerFrame,
  type ShellEvent,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveOutputHub, outputKey, terminalKey } from "@/domain/streams/liveOutput.js";

import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";

import type { RpcRouter } from "./rpcRouter.js";
import {
  attachWsSession,
  isAllowedOrigin,
  validateWsUpgrade,
  type WsSocketLike,
} from "./wsSession.js";

class FakeSocket extends EventEmitter implements WsSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly sent: ServerFrame[] = [];
  autoFlush = true;
  private readonly callbacks: Array<() => void> = [];

  send(data: string, cb?: (err?: Error) => void): void {
    this.sent.push(JSON.parse(data) as ServerFrame);
    if (cb !== undefined) {
      if (this.autoFlush) cb();
      else this.callbacks.push(() => cb());
    }
  }

  flush(): void {
    while (this.callbacks.length > 0) {
      this.callbacks.shift()?.();
    }
  }

  close(): void {
    this.readyState = 3;
    this.emit("close");
  }

  receive(frame: unknown): void {
    this.emit("message", Buffer.from(JSON.stringify(frame), "utf8"), false);
  }
}

describe("isAllowedOrigin & validateWsUpgrade", () => {
  it("allows missing origin, loopback origins, and same-host origins; blocks foreign origins", () => {
    expect(isAllowedOrigin(undefined, "127.0.0.1:4317")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:5173", "127.0.0.1:4317")).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", "127.0.0.1:4317")).toBe(true);
    expect(isAllowedOrigin("http://[::1]:5173", "127.0.0.1:4317")).toBe(true);
    expect(isAllowedOrigin("http://100.64.1.5:4317", "100.64.1.5:4317")).toBe(true);
    expect(isAllowedOrigin("https://chorus.tailnet.ts.net", "chorus.tailnet.ts.net")).toBe(true);

    expect(isAllowedOrigin("null", "127.0.0.1:4317")).toBe(false);
    expect(isAllowedOrigin("https://evil.example", "127.0.0.1:4317")).toBe(false);
    expect(isAllowedOrigin("http://100.64.1.5:9999", "100.64.1.5:4317")).toBe(false);
    expect(isAllowedOrigin("javascript:alert(1)", "127.0.0.1:4317")).toBe(false);
  });

  it("rejects mismatched ?v= with 426 and bad Origin with 403", () => {
    const okReq = { headers: { host: "127.0.0.1:4317" } } as IncomingMessage;
    expect(validateWsUpgrade(okReq, new URL("/ws?token=x", "http://localhost"))).toEqual({
      ok: true,
    });
    expect(
      validateWsUpgrade(okReq, new URL(`/ws?v=${PROTOCOL_VERSION}`, "http://localhost")),
    ).toEqual({ ok: true });

    expect(validateWsUpgrade(okReq, new URL("/ws?v=999", "http://localhost"))).toMatchObject({
      ok: false,
      status: 426,
    });

    const badOriginReq = {
      headers: { origin: "https://evil.example", host: "127.0.0.1:4317" },
    } as IncomingMessage;
    expect(validateWsUpgrade(badOriginReq, new URL("/ws", "http://localhost"))).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});

describe("attachWsSession", () => {
  let rig: StreamRig;
  let liveOutput: LiveOutputHub;

  beforeEach(() => {
    rig = createStreamRig();
    liveOutput = new LiveOutputHub();
  });

  afterEach(() => {
    vi.useRealTimers();
    rig.store.close();
  });

  function createSession(
    socket: FakeSocket,
    overrides?: {
      rpc?: RpcRouter;
      heartbeatIntervalMs?: number;
      maxPending?: number;
      maxBufferedBytes?: number;
      mayWrite?: () => boolean;
    },
  ) {
    const { logger } = recordingLogger();
    const rpc: RpcRouter = overrides?.rpc ?? {
      dispatch: vi.fn(async (method, params) => ({ echo: method, params })),
    };
    return attachWsSession(socket, {
      rpc,
      streamHub: rig.hub,
      liveOutput,
      logger,
      heartbeatIntervalMs: overrides?.heartbeatIntervalMs ?? 60_000,
      maxPending: overrides?.maxPending,
      maxBufferedBytes: overrides?.maxBufferedBytes,
      mayWrite: overrides?.mayWrite,
    });
  }

  it("sends a client that comes back the settings again, as no event told it of a change", () => {
    const socket = new FakeSocket();
    const session = createSession(socket);
    rig.store.transaction((tx) => {
      tx.setValue("preferences", { ...DEFAULT_PREFERENCES, boringSidebar: true });
    });

    socket.receive({ t: "sub", id: 4, topic: { kind: "preferences" }, afterSeq: 0 });

    expect(socket.sent).toMatchObject([
      { t: "snap", sub: 4, data: { boringSidebar: true } },
      { t: "sync", sub: 4 },
    ]);
    session.dispose();
  });

  it("answers ping with pong and dispatches req frames", async () => {
    const socket = new FakeSocket();
    const dispatch = vi
      .fn<RpcRouter["dispatch"]>()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new ValidationError("bad params"));
    const session = createSession(socket, { rpc: { dispatch } });

    socket.receive({ t: "ping" });
    socket.receive({ t: "req", id: 1, method: "devices.list", params: {} });
    socket.receive({ t: "req", id: 2, method: "projects.add", params: { path: "" } });

    await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
    expect(socket.sent).toEqual([
      { t: "pong" },
      { t: "res", id: 1, ok: true, result: { ok: true } },
      { t: "err", id: 2, error: { code: "validation", message: "bad params" } },
    ]);

    session.dispose();
  });

  it("subscribes to StreamHub topics, forwards live events, replaces duplicate subIds, and cleans up on unsub", () => {
    const socket = new FakeSocket();
    const session = createSession(socket);

    socket.receive({ t: "sub", id: 10, topic: { kind: "shell" }, afterSeq: null });
    expect(socket.sent.map((frame) => frame.t)).toEqual(["snap", "sync"]);

    const removed1: ShellEvent = { type: "project.removed", projectId: "p1" };
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", removed1);
    });
    expect(socket.sent.at(-1)).toEqual({
      t: "ev",
      sub: 10,
      seq: 1,
      event: removed1,
    });

    // Duplicate subId unsubscribes previous listener first.
    socket.receive({ t: "sub", id: 10, topic: { kind: "shell" }, afterSeq: 1 });
    const removed2: ShellEvent = { type: "project.removed", projectId: "p2" };
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", removed2);
    });
    const seq2Events = socket.sent.filter((frame) => frame.t === "ev" && frame.seq === 2);
    expect(seq2Events).toHaveLength(1);

    socket.receive({ t: "unsub", id: 10 });
    const removed3: ShellEvent = { type: "project.removed", projectId: "p3" };
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", removed3);
    });
    expect(socket.sent.filter((frame) => frame.t === "ev" && frame.seq === 3)).toHaveLength(0);

    session.dispose();
  });

  it("subscribes to LiveOutputHub output and terminal topics and forwards replace/append/subend", () => {
    const socket = new FakeSocket();
    const session = createSession(socket);

    const outKey = outputKey("t1", "cmd-1");
    liveOutput.append(outKey, "first\n");
    socket.receive({
      t: "sub",
      id: 1,
      topic: { kind: "output", threadId: "t1", itemId: "cmd-1" },
      afterSeq: null,
    });
    liveOutput.append(outKey, "second\n");
    liveOutput.close(outKey);

    const termKey = terminalKey("term-9");
    liveOutput.replace(termKey, "prompt> ");
    socket.receive({
      t: "sub",
      id: 2,
      topic: { kind: "terminal", terminalId: "term-9" },
      afterSeq: null,
    });
    liveOutput.shutdown();

    expect(socket.sent).toEqual([
      { t: "out", sub: 1, mode: "replace", text: "first\n" },
      { t: "out", sub: 1, mode: "append", text: "second\n" },
      { t: "subend", sub: 1, reason: "removed" },
      { t: "out", sub: 2, mode: "replace", text: "prompt> " },
      { t: "subend", sub: 2, reason: "closed" },
    ]);

    session.dispose();
  });

  it("ends a subscription with overflow and unsubscribes when pending messages exceed maxPending", () => {
    const socket = new FakeSocket();
    socket.autoFlush = false;
    const session = createSession(socket, { maxPending: 3 });

    socket.receive({ t: "sub", id: 7, topic: { kind: "shell" }, afterSeq: null });
    // snap (1) + sync (2) are pending; next event makes 3; 4th overflows.
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", { type: "a" });
      tx.appendEvent("shell", { type: "b" });
      tx.appendEvent("shell", { type: "c" });
    });

    expect(socket.sent).toEqual([
      expect.objectContaining({ t: "snap", sub: 7 }),
      { t: "sync", sub: 7, seq: 0 },
      { t: "ev", sub: 7, seq: 1, event: { type: "a" } },
      { t: "subend", sub: 7, reason: "overflow" },
    ]);

    // Subsequent events are no longer delivered after overflow unsubscribe.
    socket.flush();
    rig.unitOfWork.run((tx) => {
      tx.appendEvent("shell", { type: "d" });
    });
    expect(socket.sent).toHaveLength(4);

    session.dispose();
  });

  describe("a terminal, for a device without write access", () => {
    const terminal = terminalKey("term-1");
    const command = outputKey("thread-1", "item-1");
    const refusal = {
      t: "subend",
      reason: "closed",
      message: "This device needs write access to watch terminals",
    };

    it("sends nothing of it and says why, whether or not the terminal exists", () => {
      const socket = new FakeSocket();
      liveOutput.append(terminal, "APP_KEY=secret");
      createSession(socket, { mayWrite: () => false });

      socket.receive({
        t: "sub",
        id: 1,
        topic: { kind: "terminal", terminalId: "term-1" },
        afterSeq: null,
      });
      socket.receive({
        t: "sub",
        id: 2,
        topic: { kind: "terminal", terminalId: "no-such" },
        afterSeq: null,
      });
      liveOutput.append(terminal, "more");

      expect(socket.sent).toEqual([
        { ...refusal, sub: 1 },
        { ...refusal, sub: 2 },
      ]);
    });

    it("ends the terminals it watches the moment its access is taken away, and nothing else", () => {
      const socket = new FakeSocket();
      let allowed = true;
      liveOutput.append(terminal, "before");
      liveOutput.append(command, "building");
      const session = createSession(socket, { mayWrite: () => allowed });
      socket.receive({
        t: "sub",
        id: 1,
        topic: { kind: "terminal", terminalId: "term-1" },
        afterSeq: null,
      });
      socket.receive({
        t: "sub",
        id: 2,
        topic: { kind: "output", threadId: "thread-1", itemId: "item-1" },
        afterSeq: null,
      });
      session.permissionsChanged();
      expect(socket.sent.filter((frame) => frame.t === "subend")).toEqual([]);

      allowed = false;
      session.permissionsChanged();
      liveOutput.append(terminal, "after");
      liveOutput.append(command, " done");

      expect(socket.sent).toEqual([
        { t: "out", sub: 1, mode: "replace", text: "before" },
        { t: "out", sub: 2, mode: "replace", text: "building" },
        { ...refusal, sub: 1 },
        { t: "out", sub: 2, mode: "append", text: " done" },
      ]);
    });
  });

  it("sends periodic pong heartbeats and stops cleanly on socket close", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    createSession(socket, { heartbeatIntervalMs: 500 });

    vi.advanceTimersByTime(1100);
    expect(socket.sent).toEqual([{ t: "pong" }, { t: "pong" }]);

    socket.close();
    vi.advanceTimersByTime(2000);
    expect(socket.sent).toHaveLength(2);
  });
});
