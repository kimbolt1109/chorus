import { ProviderError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";
import {
  JsonRpcError,
  JsonRpcPeer,
  type JsonRpcPeerOptions,
} from "@/infrastructure/process/jsonRpcPeer.js";
import { configureLogging } from "@/lib/logger.js";

import { nodeScript } from "@tests/support/nodeScript.js";

vi.setConfig({ testTimeout: 30_000 });

const FAKE_PEER = `
process.stdin.setEncoding('utf8');
let buffer = '';
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');
const handle = (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    send({ method: 'got-response', params: msg });
    return;
  }
  if (msg.id === undefined) {
    send({ method: 'saw-notification', params: msg });
    return;
  }
  switch (msg.method) {
    case 'echo': send({ id: msg.id, result: msg.params }); break;
    case 'id': send({ id: msg.id, result: msg.id }); break;
    case 'dialect': send({ id: msg.id, result: { jsonrpc: msg.jsonrpc ?? null } }); break;
    case 'delayed': setTimeout(() => send({ id: msg.id, result: msg.params.label }), msg.params.delayMs); break;
    case 'fail': send({ id: msg.id, error: { code: -32000, message: 'boom', data: { why: 'test' } } }); break;
    case 'silent': break;
    case 'nullError': send({ id: msg.id, result: { fine: true }, error: null }); break;
    case 'ask': send({ id: msg.params.askId, method: 'item/ask', params: { q: 1 } }); send({ id: msg.id, result: 'asked' }); break;
    case 'progress': send({ method: 'progress', params: { pct: 50 } }); send({ method: 'explode', params: {} }); send({ id: msg.id, result: 'ok' }); break;
    case 'garbage':
      process.stdout.write('this is not json\\n\\n');
      send({ id: 999, result: 'stray' });
      process.stdout.write('[1]\\n');
      send({ foo: 1 });
      send({ id: msg.id, result: 'after garbage' });
      break;
    case 'die': process.exit(0); break;
    default: send({ id: msg.id, error: { code: -32601, message: 'no such method' } });
  }
};
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    handle(line);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

interface Notification {
  method: string;
  params: unknown;
}

interface Connection {
  peer: JsonRpcPeer;
  proc: CliProcess;
  notifications: Notification[];
  protocolErrors: { line: string; error: Error }[];
  requests: { method: string; params: unknown; id: string | number }[];
}

const open: CliProcess[] = [];

function connect(overrides: Partial<JsonRpcPeerOptions> = {}): Connection {
  const proc = spawnCli({ ...nodeScript(FAKE_PEER), cwd: process.cwd(), env: {} });
  open.push(proc);
  const notifications: Notification[] = [];
  const protocolErrors: Connection["protocolErrors"] = [];
  const requests: Connection["requests"] = [];
  const peer = new JsonRpcPeer({
    process: proc,
    dialect: { jsonrpcField: false },
    requestTimeoutMs: 5000,
    onRequest: (method, params, id) => {
      requests.push({ method, params, id });
      return Promise.resolve("handled");
    },
    onNotification: (method, params) => notifications.push({ method, params }),
    onProtocolError: (line, error) => protocolErrors.push({ line, error }),
    ...overrides,
  });
  peer.start();
  return { peer, proc, notifications, protocolErrors, requests };
}

function notificationsNamed(connection: Connection, method: string): unknown[] {
  return connection.notifications.filter((n) => n.method === method).map((n) => n.params);
}

const logLines: string[] = [];

beforeEach(() => {
  logLines.length = 0;
  configureLogging({ level: "debug", sink: (line) => logLines.push(line) });
});

afterEach(async () => {
  configureLogging({ level: "info" });
  await Promise.all(open.splice(0).map((proc) => proc.terminate(200)));
});

describe("JsonRpcPeer requests", () => {
  it("resolves a request with the result of the response that carries its id", async () => {
    const { peer } = connect();
    expect(await peer.request("echo", { value: 42 })).toEqual({ value: 42 });
  });

  it("numbers its requests from 1", async () => {
    const { peer } = connect();
    expect(await peer.request("id", {})).toBe(1);
    expect(await peer.request("id", {})).toBe(2);
  });

  it("matches responses to requests that complete out of order", async () => {
    const { peer } = connect();
    const slow = peer.request<string>("delayed", { label: "slow", delayMs: 150 });
    const fast = peer.request<string>("delayed", { label: "fast", delayMs: 0 });
    expect(await fast).toBe("fast");
    expect(await slow).toBe("slow");
  });

  it("rejects with a JsonRpcError that keeps the code, message and data", async () => {
    const { peer } = connect();
    const error: unknown = await peer.request("fail", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(JsonRpcError);
    expect(error).toMatchObject({ code: -32000, message: "boom", data: { why: "test" } });
  });

  it("resolves with the result when a successful response also carries a null error", async () => {
    const { peer } = connect();
    expect(await peer.request("nullError", {})).toEqual({ fine: true });
  });

  it("rejects with a transport error that names the method when a request times out", async () => {
    const { peer } = connect();
    const error: unknown = await peer
      .request("silent", {}, { timeoutMs: 100 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      failure: { class: "transport_error", message: "request silent timed out after 100 ms" },
    });
  });

  it("applies requestTimeoutMs when the request sets no timeout of its own", async () => {
    const { peer } = connect({ requestTimeoutMs: 80 });
    await expect(peer.request("silent", {})).rejects.toMatchObject({
      failure: { message: "request silent timed out after 80 ms" },
    });
  });
});

describe("JsonRpcPeer framing", () => {
  it("omits the jsonrpc field when the dialect has none", async () => {
    const connection = connect({ dialect: { jsonrpcField: false } });
    expect(await connection.peer.request("dialect", {})).toEqual({ jsonrpc: null });
    connection.peer.notify("ping", { n: 1 });
    await vi.waitFor(() =>
      expect(notificationsNamed(connection, "saw-notification")).toHaveLength(1),
    );
    expect(notificationsNamed(connection, "saw-notification")[0]).toEqual({
      method: "ping",
      params: { n: 1 },
    });
  });

  it("adds jsonrpc 2.0 to requests and notifications when the dialect has the field", async () => {
    const connection = connect({ dialect: { jsonrpcField: true } });
    expect(await connection.peer.request("dialect", {})).toEqual({ jsonrpc: "2.0" });
    connection.peer.notify("ping", { n: 1 });
    await vi.waitFor(() =>
      expect(notificationsNamed(connection, "saw-notification")).toHaveLength(1),
    );
    expect(notificationsNamed(connection, "saw-notification")[0]).toEqual({
      jsonrpc: "2.0",
      method: "ping",
      params: { n: 1 },
    });
  });
});

describe("JsonRpcPeer incoming frames", () => {
  it("passes notifications to onNotification and keeps reading when the handler throws", async () => {
    const connection = connect({
      onNotification: (method, params) => {
        connection.notifications.push({ method, params });
        if (method === "explode") throw new Error("handler failed");
      },
    });
    expect(await connection.peer.request("progress", {})).toBe("ok");
    expect(notificationsNamed(connection, "progress")).toEqual([{ pct: 50 }]);
    expect(notificationsNamed(connection, "explode")).toEqual([{}]);
    expect(logLines.some((line) => line.includes("notification handler threw"))).toBe(true);
  });

  it("answers an incoming request with the result of onRequest, echoing a string id", async () => {
    const connection = connect();
    await connection.peer.request("ask", { askId: "srv-1" });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(connection.requests).toEqual([{ method: "item/ask", params: { q: 1 }, id: "srv-1" }]);
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({
      id: "srv-1",
      result: "handled",
    });
  });

  it("echoes a numeric id when answering an incoming request", async () => {
    const connection = connect();
    await connection.peer.request("ask", { askId: 41 });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({
      id: 41,
      result: "handled",
    });
  });

  it("replies with a null result when onRequest resolves with nothing", async () => {
    const connection = connect({ onRequest: () => Promise.resolve(undefined) });
    await connection.peer.request("ask", { askId: "a" });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({ id: "a", result: null });
  });

  it("replies with the code and data of a JsonRpcError thrown by onRequest", async () => {
    const connection = connect({
      onRequest: () => Promise.reject(new JsonRpcError(-32602, "bad params", { field: "x" })),
    });
    await connection.peer.request("ask", { askId: "a" });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({
      id: "a",
      error: { code: -32602, message: "bad params", data: { field: "x" } },
    });
  });

  it("replies with -32603 when onRequest fails with any other error", async () => {
    const connection = connect({ onRequest: () => Promise.reject(new Error("handler broke")) });
    await connection.peer.request("ask", { askId: "a" });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({
      id: "a",
      error: { code: -32603, message: "handler broke" },
    });
  });

  it("replies with -32603 when onRequest throws before returning a promise", async () => {
    const connection = connect({
      onRequest: () => {
        throw new Error("sync failure");
      },
    });
    await connection.peer.request("ask", { askId: "a" });
    await vi.waitFor(() => expect(notificationsNamed(connection, "got-response")).toHaveLength(1));
    expect(notificationsNamed(connection, "got-response")[0]).toEqual({
      id: "a",
      error: { code: -32603, message: "sync failure" },
    });
  });

  it("reports malformed lines and unknown response ids, then keeps reading", async () => {
    const connection = connect();
    expect(await connection.peer.request("garbage", {})).toBe("after garbage");
    const reasons = connection.protocolErrors.map(
      (entry) => `${entry.line} => ${entry.error.message}`,
    );
    expect(reasons).toEqual([
      expect.stringContaining("this is not json => "),
      expect.stringContaining("response to unknown request id 999"),
      "[1] => frame is not a JSON object",
      '{"foo":1} => frame is not a request, response or notification',
    ]);
    expect(await connection.peer.request("echo", "still alive")).toBe("still alive");
  });

  it("survives a protocol error handler that throws", async () => {
    const connection = connect({
      onProtocolError: () => {
        throw new Error("handler failed");
      },
    });
    expect(await connection.peer.request("garbage", {})).toBe("after garbage");
    expect(logLines.some((line) => line.includes("protocol error handler threw"))).toBe(true);
  });
});

describe("JsonRpcPeer shutdown", () => {
  it("rejects every pending request and resolves closed when the process ends its output", async () => {
    const { peer } = connect();
    const first = peer.request("silent", {}).catch((caught: unknown) => caught);
    const second = peer.request("die", {}).catch((caught: unknown) => caught);
    await peer.closed;
    for (const error of [await first, await second]) {
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ failure: { class: "transport_error" } });
    }
  });

  it("rejects a request made after the process closed", async () => {
    const { peer } = connect();
    await peer.request("die", {}).catch(() => undefined);
    await peer.closed;
    await expect(peer.request("echo", {})).rejects.toMatchObject({
      failure: { class: "transport_error" },
    });
  });

  it("rejects the request and throws from notify when stdin is already closed", async () => {
    const { peer, proc } = connect();
    proc.closeStdin();
    await expect(peer.request("echo", {})).rejects.toMatchObject({
      failure: { class: "transport_error", retryable: false },
    });
    expect(() => peer.notify("ping", {})).toThrow(ProviderError);
  });

  it("leaves the closed promise pending until start is called", async () => {
    const proc = spawnCli({ ...nodeScript(FAKE_PEER), cwd: process.cwd(), env: {} });
    open.push(proc);
    const peer = new JsonRpcPeer({
      process: proc,
      dialect: { jsonrpcField: false },
      requestTimeoutMs: 1000,
      onRequest: () => Promise.resolve(null),
      onNotification: () => undefined,
    });
    proc.closeStdin();
    const outcome = await Promise.race([
      peer.closed.then(() => "closed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
    ]);
    expect(outcome).toBe("pending");
    peer.start();
    await peer.closed;
  });
});

describe("JsonRpcError", () => {
  it("carries the code and data next to the message", () => {
    const error = new JsonRpcError(-32601, "no such method", { method: "x" });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "JsonRpcError",
      code: -32601,
      message: "no such method",
      data: { method: "x" },
    });
  });
});
