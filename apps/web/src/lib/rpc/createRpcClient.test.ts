import { describeNoAnswer, HEARTBEAT_INTERVAL_MS, requestLimitMs } from "@chorus/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RpcError, type RpcClient } from "./createRpcClient";
import { rpcFixture } from "./rpc.fixtures";

const clients: RpcClient[] = [];
function setup(random?: () => number) {
  const fixture = rpcFixture(random);
  clients.push(fixture.client);
  return fixture;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.close());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function handlers() {
  return {
    snapshot: vi.fn(),
    event: vi.fn(),
    synced: vi.fn(),
    ended: vi.fn(),
    resyncing: vi.fn(),
    output: vi.fn(),
  };
}

it("encodes the launcher token into the secure socket URL and validates the response", async () => {
  const { client, socket, frame } = setup();
  expect(client.state).toBe("connecting");
  expect(socket().url).toBe("wss://example.test/ws?token=a+%2B+b");
  socket().open();
  const pending = client.call("threads.interrupt", { threadId: "t1" });
  const sent = frame("req");
  expect(sent).toEqual({
    t: "req",
    id: sent.id,
    method: "threads.interrupt",
    params: { threadId: "t1" },
  });
  socket().receive({
    t: "res",
    id: sent.id,
    ok: true,
    result: { ok: true, extra: "stripped by schema" },
  });
  await expect(pending).resolves.toEqual({ ok: true });
});

it("rejects invalid input before sending a frame", async () => {
  const { client, socket, frames } = setup();
  socket().open();
  await expect(client.call("threads.interrupt", { threadId: "" })).rejects.toMatchObject({
    code: "validation",
  });
  expect(frames).toEqual([]);
});

it("rejects a response whose payload violates the method result schema", async () => {
  const { client, socket, frame } = setup();
  socket().open();
  const pending = client.call("threads.interrupt", { threadId: "t1" });
  socket().receive({ t: "res", id: frame("req").id, ok: true, result: { ok: false } });
  await expect(pending).rejects.toMatchObject({ name: "RpcError", code: "invalid_response" });
});

it("rejects err frames as typed RPC errors", async () => {
  const { client, socket, frame } = setup();
  socket().open();
  const pending = client.call("threads.delete", { threadId: "missing" });
  socket().receive({
    t: "err",
    id: frame("req").id,
    error: { code: "not_found", message: "Thread missing" },
  });
  await expect(pending).rejects.toBeInstanceOf(RpcError);
  await expect(pending).rejects.toMatchObject({ code: "not_found", message: "Thread missing" });
});

it("gives a commit the time its hooks may take, and then says that it may still be running", async () => {
  const { client, socket } = setup();
  socket().open();
  const pending = client.call("git.commit", { projectId: "p1" });
  let outcome = "waiting";
  pending.catch((error: RpcError) => (outcome = `${error.code}: ${error.message}`));
  // The server answers the pings in between, so the connection counts as alive.
  const limitMs = requestLimitMs("git.commit");
  for (let waited = 5_000; waited < limitMs; waited += 5_000) {
    await vi.advanceTimersByTimeAsync(5_000);
    socket().receive({ t: "pong" });
  }
  expect(outcome).toBe("waiting");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(outcome).toBe("timeout: " + describeNoAnswer(limitMs));
});

it("rejects a request after thirty seconds and discards late responses", async () => {
  const { client, socket, frame } = setup();
  socket().open();
  const pending = client.call("threads.interrupt", { threadId: "t1" });
  const rejected = expect(pending).rejects.toMatchObject({ code: "timeout" });
  vi.advanceTimersByTime(29_999);
  expect(client.state).toBe("open");
  vi.advanceTimersByTime(1);
  await rejected;
  socket().receive({ t: "res", id: frame("req").id, ok: true, result: { ok: true } });
});

it("rejects all pending calls on disconnect without sending them again", async () => {
  const { client, socket, frames } = setup();
  socket().open();
  const first = client.call("threads.interrupt", { threadId: "t1" });
  const second = client.call("devices.list", {});
  socket().close(1006);
  await expect(first).rejects.toMatchObject({ code: "disconnected" });
  await expect(second).rejects.toMatchObject({ code: "disconnected" });
  vi.advanceTimersByTime(500);
  socket().open();
  expect(frames.filter(({ t }) => t === "req")).toHaveLength(2);
});

it("delivers snapshot, noncontiguous events and sync in wire order", () => {
  const { client, socket, frame } = setup();
  const listener = handlers();
  const unsubscribe = client.subscribe({ kind: "shell" }, listener);
  socket().open();
  const sub = frame("sub").id;
  expect(frame("sub").afterSeq).toBeNull();
  socket().receive({ t: "snap", sub, seq: 3, data: { name: "original" } });
  socket().receive({ t: "ev", sub, seq: 14, event: { name: "updated" } });
  socket().receive({ t: "sync", sub, seq: 14 });
  expect(listener.snapshot).toHaveBeenCalledWith(3, { name: "original" });
  expect(listener.event).toHaveBeenCalledWith(14, { name: "updated" });
  expect(listener.synced).toHaveBeenCalledWith(14);
  expect(listener.snapshot).toHaveBeenCalledBefore(listener.event);
  expect(listener.event).toHaveBeenCalledBefore(listener.synced);
  unsubscribe();
  expect(frame("unsub")).toEqual({ t: "unsub", id: sub });
});

it("resumes every live topic at its own cursor and suppresses duplicate events", () => {
  const { client, socket, frames, frame } = setup();
  const shell = handlers();
  const thread = handlers();
  socket().open();
  client.subscribe({ kind: "shell" }, shell);
  const shellId = frame("sub").id;
  client.subscribe({ kind: "thread", threadId: "t1" }, thread);
  const threadId = frame("sub").id;
  socket().receive({ t: "snap", sub: shellId, seq: 3, data: {} });
  socket().receive({ t: "snap", sub: threadId, seq: 8, data: {} });
  socket().receive({ t: "ev", sub: shellId, seq: 11, event: "applied" });
  const first = socket();
  first.close(1006);
  vi.advanceTimersByTime(500);
  socket().open();
  expect(frames.slice(-2)).toEqual([
    { t: "sub", id: shellId, topic: { kind: "shell" }, afterSeq: 11 },
    { t: "sub", id: threadId, topic: { kind: "thread", threadId: "t1" }, afterSeq: 8 },
  ]);
  socket().receive({ t: "ev", sub: shellId, seq: 11, event: "duplicate" });
  socket().receive({ t: "ev", sub: shellId, seq: 25, event: "missed" });
  socket().receive({ t: "sync", sub: shellId, seq: 25 });
  expect(shell.event.mock.calls).toEqual([
    [11, "applied"],
    [25, "missed"],
  ]);
  expect(shell.synced).toHaveBeenCalledWith(25);
  expect(thread.snapshot).toHaveBeenCalledTimes(1);
});

it("requests a fresh snapshot after overflow and ignores frames from the old subscription", () => {
  const { client, socket, frame } = setup();
  const listener = handlers();
  socket().open();
  const unsubscribe = client.subscribe({ kind: "shell" }, listener);
  const old = frame("sub").id;
  socket().receive({ t: "snap", sub: old, seq: 50, data: "old" });
  socket().receive({ t: "subend", sub: old, reason: "overflow" });
  const fresh = frame("sub");
  expect(fresh.afterSeq).toBeNull();
  expect(fresh.id).not.toBe(old);
  expect(listener.resyncing).toHaveBeenCalledOnce();
  expect(listener.ended).not.toHaveBeenCalled();
  socket().receive({ t: "ev", sub: old, seq: 51, event: "expired" });
  socket().receive({ t: "snap", sub: fresh.id, seq: 2, data: "fresh" });
  socket().receive({ t: "ev", sub: fresh.id, seq: 7, event: "new" });
  expect(listener.snapshot).toHaveBeenLastCalledWith(2, "fresh");
  expect(listener.event.mock.calls).toEqual([[7, "new"]]);
  unsubscribe();
  expect(frame("unsub").id).toBe(fresh.id);
});

it.each(["removed", "error", "closed"] as const)(
  "ends a %s subscription without resuming it",
  (reason) => {
    const { client, socket, frame, frames } = setup();
    const listener = handlers();
    socket().open();
    client.subscribe({ kind: "shell" }, listener);
    socket().receive({ t: "subend", sub: frame("sub").id, reason, message: "Ended" });
    expect(listener.ended).toHaveBeenCalledWith(reason, "Ended");
    socket().close(1006);
    vi.advanceTimersByTime(500);
    socket().open();
    expect(frames).toHaveLength(1);
  },
);

it("forwards output updates independently of the durable cursor", () => {
  const { client, socket, frame } = setup();
  const listener = handlers();
  socket().open();
  client.subscribe({ kind: "output", threadId: "t1", itemId: "command" }, listener);
  const sub = frame("sub").id;
  socket().receive({ t: "out", sub, mode: "replace", text: "first" });
  socket().receive({ t: "out", sub, mode: "append", text: "second" });
  expect(listener.output.mock.calls).toEqual([
    ["replace", "first"],
    ["append", "second"],
  ]);
});

it("sends heartbeats and reconnects after two intervals of silence", () => {
  const { client, socket, sockets, frames } = setup();
  socket().open();
  vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
  expect(frames).toContainEqual({ t: "ping" });
  socket().receive({ t: "pong" });
  vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
  expect(client.state).toBe("open");
  vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
  expect(client.state).toBe("reconnecting");
  vi.advanceTimersByTime(500);
  expect(sockets).toHaveLength(2);
  socket().open();
  expect(client.state).toBe("open");
});

it("backs off to fifteen seconds when sockets open and close before a valid frame", () => {
  const { socket, sockets } = setup();
  [500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000].forEach((delay, index) => {
    socket().open();
    socket().close(1006);
    vi.advanceTimersByTime(delay - 1);
    expect(sockets).toHaveLength(index + 1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(index + 2);
  });
  socket().open();
  socket().receive({ t: "pong" });
  socket().close(1006);
  vi.advanceTimersByTime(500);
  expect(sockets).toHaveLength(9);
});

it.each([
  [0, 400],
  [1, 600],
])("applies jitter for a random value of %s", (random, delay) => {
  const { socket, sockets } = setup(() => random);
  socket().close(1006);
  vi.advanceTimersByTime(delay - 1);
  expect(sockets).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(sockets).toHaveLength(2);
});

it("stops reconnecting after a 4401 close and notifies state observers", async () => {
  const { client, socket, sockets } = setup();
  const listen = vi.fn();
  const unlisten = client.onStateChange(listen);
  socket().open();
  const pending = client.call("devices.list", {});
  socket().close(4401);
  await expect(pending).rejects.toMatchObject({ code: "unauthorized" });
  expect(client.state).toBe("unauthorized");
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(1);
  expect(listen.mock.calls).toEqual([["open"], ["unauthorized"]]);
  unlisten();
  client.close();
  expect(listen).toHaveBeenCalledTimes(2);
});

it("logs invalid server frames and continues processing valid ones", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { client, socket, frame } = setup();
  socket().open();
  const pending = client.call("devices.list", {});
  const id = frame("req").id;
  socket().receiveText("not JSON");
  socket().receive({ t: "res", id, ok: false });
  socket().receive({ t: "res", id, ok: true, result: [] });
  await expect(pending).resolves.toEqual([]);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenNthCalledWith(1, "Ignoring an invalid Chorus WebSocket frame", {
    type: "unknown",
    issues: ["Invalid JSON"],
  });
  expect(warn).toHaveBeenNthCalledWith(2, "Ignoring an invalid Chorus WebSocket frame", {
    type: "res",
    issues: [
      expect.objectContaining({
        path: "ok",
        code: expect.any(String),
        message: expect.any(String),
      }),
      expect.objectContaining({
        path: "result",
        code: expect.any(String),
        message: expect.any(String),
      }),
    ],
  });
});

it("closes explicitly, rejecting calls and ending subscriptions without reconnecting", async () => {
  const { client, socket, sockets } = setup();
  const listener = handlers();
  socket().open();
  client.subscribe({ kind: "shell" }, listener);
  const pending = client.call("devices.list", {});
  client.close();
  await expect(pending).rejects.toMatchObject({ code: "closed" });
  expect(listener.ended).toHaveBeenCalledWith("closed", "The connection closed");
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(1);
  expect(client.state).toBe("closed");
});

it("updates the socket token and reconnects cleanly from unauthorized via setToken", async () => {
  const { client, socket, sockets } = setup();
  socket().open();
  socket().close(4401);
  expect(client.state).toBe("unauthorized");

  client.setToken("paired-device-token");
  expect(client.state).toBe("connecting");
  expect(sockets).toHaveLength(2);
  expect(socket().url).toBe("wss://example.test/ws?token=paired-device-token");
  socket().open();
  expect(client.state).toBe("open");
});
