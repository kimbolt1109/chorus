import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMcpHubRequest } from "@/api/mcpHubRoute.js";
import type { McpEndpointPort, McpStream } from "@/domain/mcpHub/mcpHubPorts.js";
import { resultMessage, type McpMessage } from "@/domain/mcpHub/mcpMessages.js";

const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const CALL = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } };

let server: Server;
let base: string;
let remoteAddress: string | null;
let calls: { message: McpMessage; stream: McpStream; gone: () => void }[];
let listeners: Set<McpStream>;

const endpoint: McpEndpointPort = {
  handle(message, openStream) {
    if (!("id" in message)) return null;
    if ("method" in message && message.method === "tools/list") {
      return resultMessage(message.id, { tools: [] });
    }
    const gone = vi.fn();
    calls.push({ message, stream: openStream(gone), gone });
    return null;
  },
  listen(stream) {
    listeners.add(stream);
    return () => void listeners.delete(stream);
  },
};

beforeEach(async () => {
  calls = [];
  listeners = new Set();
  remoteAddress = null;
  const hub = {
    endpoint: (token: string, name: string) =>
      token === "secret" && name === "my notes" ? endpoint : null,
  };
  server = createServer((req, res) => {
    if (remoteAddress !== null) {
      Object.defineProperty(req.socket, "remoteAddress", { value: remoteAddress });
    }
    void handleMcpHubRequest(req, res, new URL(req.url ?? "/", base), hub).then((handled) => {
      if (!handled) res.writeHead(418).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const post = (body: unknown, path = "/mcp/hub/secret/my%20notes", signal?: AbortSignal) =>
  fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: signal ?? null,
  });

describe("the address of a session's MCP servers", () => {
  it("answers what is known as JSON, and accepts a notification", async () => {
    const answer = await post(LIST);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toContain("application/json");
    expect(await answer.json()).toEqual(resultMessage(1, { tools: [] }));
    const told = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(told.status).toBe(202);
  });

  it("begins a call's answer at once and sends its messages as they come", async () => {
    const answer = await post(CALL);
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    const progress = { jsonrpc: "2.0" as const, method: "notifications/progress", params: {} };
    calls[0]?.stream.send(progress);
    calls[0]?.stream.send(resultMessage(2, "done"));
    calls[0]?.stream.end();

    expect(await answer.text()).toBe(
      `event: message\ndata: ${JSON.stringify(progress)}\n\n` +
        `event: message\ndata: ${JSON.stringify(resultMessage(2, "done"))}\n\n`,
    );
    expect(calls[0]?.gone).not.toHaveBeenCalled();
  });

  it("notices that the client left before the answer was there", async () => {
    const leaving = new AbortController();
    await post(CALL, undefined, leaving.signal);
    leaving.abort();
    await vi.waitUntil(() => vi.mocked(calls[0]?.gone)?.mock.calls.length === 1);
    expect(() => calls[0]?.stream.end()).not.toThrow();
  });

  it("keeps a stream for news open until the client leaves", async () => {
    const leaving = new AbortController();
    const news = await fetch(`${base}/mcp/hub/secret/my%20notes`, { signal: leaving.signal });
    expect(news.headers.get("content-type")).toBe("text/event-stream");
    expect(listeners.size).toBe(1);
    leaving.abort();
    await vi.waitUntil(() => listeners.size === 0);
  });

  it("shows every 20 seconds that a silent answer is still coming", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const answer = await post(CALL);
      vi.advanceTimersByTime(19_000);
      vi.advanceTimersByTime(22_000);
      calls[0]?.stream.end();
      vi.advanceTimersByTime(60_000);
      expect(await answer.text()).toBe(": \n\n: \n\n");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not there for a wrong token, another server or another path", async () => {
    for (const path of [
      "/mcp/hub/guess/my%20notes",
      "/mcp/hub/secret/other",
      "/mcp/hub/secret",
      "/mcp/hub/secret/my%20notes/more",
      "/mcp/hub/secret/%E0%A4%A",
    ]) {
      expect((await post(LIST, path)).status, path).toBe(404);
    }
    expect((await post(LIST, "/mcp/other")).status).toBe(418);
  });

  it("is not there for another computer, even with the right token", async () => {
    remoteAddress = "192.168.1.20";
    expect((await post(LIST)).status).toBe(404);
    expect((await post("{ not json")).status).toBe(404);
  });

  it("refuses a body over 8 MB, and one that is not an MCP message", async () => {
    expect((await post("{ not json")).status).toBe(400);
    expect((await post([LIST])).status).toBe(400);
    const status = await new Promise((resolve, reject) => {
      const req = request(`${base}/mcp/hub/secret/my%20notes`, { method: "POST" }, (res) => {
        resolve(res.statusCode);
        res.resume();
      });
      req.on("error", reject);
      req.setHeader("content-length", 8 * 1024 * 1024 + 1);
      req.flushHeaders();
      req.write(Buffer.alloc(1024));
    });
    expect(status).toBe(413);
  });
});
