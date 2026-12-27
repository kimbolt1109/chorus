import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import { ValidationError } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { TeamBridgePort } from "@/domain/teams/teamPorts.js";
import { TEAM_TOOLS_INSTRUCTIONS } from "@/domain/teams/teamTools.js";

import { recordingLogger } from "@tests/support/loggers.js";

import { handleTeamMcpRequest, isLoopbackAddress } from "./teamMcpRoute.js";

interface FakeResState {
  status: number;
  headers: Record<string, string>;
  body: string;
  res: ServerResponse;
}

function makeFakeReq(options: {
  method: string;
  url: string;
  remoteAddress?: string;
  body?: string;
}): IncomingMessage {
  const emitter = new EventEmitter() as IncomingMessage;
  emitter.method = options.method;
  emitter.url = options.url;
  emitter.headers = {};
  (emitter as unknown as { socket: { remoteAddress?: string } }).socket = {
    remoteAddress: options.remoteAddress,
  };
  queueMicrotask(() => {
    if (options.body !== undefined) {
      emitter.emit("data", Buffer.from(options.body, "utf8"));
    }
    emitter.emit("end");
  });
  return emitter;
}

function makeFakeRes(): FakeResState {
  const state: FakeResState = {
    status: 0,
    headers: {},
    body: "",
    res: undefined as unknown as ServerResponse,
  };
  const fake = {
    headersSent: false,
    writeHead(status: number, headers?: Record<string, string>) {
      fake.headersSent = true;
      state.status = status;
      if (headers !== undefined) state.headers = headers;
      return fake;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        state.body = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
      return fake;
    },
  };
  state.res = fake as unknown as ServerResponse;
  return state;
}

function makeBridge(): TeamBridgePort {
  return {
    isValidToken: vi.fn((token: string) => token === "agent-tok-1"),
    listTools: vi.fn(() => [
      {
        name: "team_post",
        description: "Post to the team board",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
    ]),
    handleToolCall: vi.fn(async (_token, name, args) => ({
      content: [{ type: "text" as const, text: `called ${name}: ${JSON.stringify(args)}` }],
    })),
  };
}

describe("isLoopbackAddress", () => {
  it("accepts only loopback addresses", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.50")).toBe(false);
    expect(isLoopbackAddress("100.64.0.1")).toBe(false);
    expect(isLoopbackAddress("::ffff:192.168.1.50")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});

describe("handleTeamMcpRequest", () => {
  it("returns 404 JSON for /.well-known/oauth-protected-resource and subpaths", async () => {
    const bridge = makeBridge();
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp/team/agent-tok-1",
    ]) {
      const req = makeFakeReq({ method: "GET", url: path, remoteAddress: "192.168.1.2" });
      const res = makeFakeRes();
      const handled = await handleTeamMcpRequest(
        req,
        res.res,
        new URL(path, "http://localhost"),
        bridge,
      );
      expect(handled).toBe(true);
      expect(res.status).toBe(404);
      expect(JSON.parse(res.body)).toEqual({ error: "not_found" });
    }
  });

  it("enforces loopback BEFORE checking token (ADR 009)", async () => {
    const bridge = makeBridge();
    const url = new URL("/mcp/team/agent-tok-1", "http://localhost");
    const req = makeFakeReq({
      method: "POST",
      url: url.pathname,
      remoteAddress: "100.64.0.9",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const res = makeFakeRes();

    const handled = await handleTeamMcpRequest(req, res.res, url, bridge);
    expect(handled).toBe(true);
    expect(res.status).toBe(404);
    expect(bridge.isValidToken).not.toHaveBeenCalled();
  });

  it("returns 404 for unknown tokens, 405 for GET, and 204 for DELETE", async () => {
    const bridge = makeBridge();

    const badUrl = new URL("/mcp/team/wrong-token", "http://localhost");
    const badRes = makeFakeRes();
    await handleTeamMcpRequest(
      makeFakeReq({ method: "POST", url: badUrl.pathname, remoteAddress: "127.0.0.1" }),
      badRes.res,
      badUrl,
      bridge,
    );
    expect(badRes.status).toBe(404);

    const goodUrl = new URL("/mcp/team/agent-tok-1", "http://localhost");
    const getRes = makeFakeRes();
    await handleTeamMcpRequest(
      makeFakeReq({ method: "GET", url: goodUrl.pathname, remoteAddress: "::1" }),
      getRes.res,
      goodUrl,
      bridge,
    );
    expect(getRes.status).toBe(405);

    const delRes = makeFakeRes();
    await handleTeamMcpRequest(
      makeFakeReq({ method: "DELETE", url: goodUrl.pathname, remoteAddress: "::ffff:127.0.0.1" }),
      delRes.res,
      goodUrl,
      bridge,
    );
    expect(delRes.status).toBe(204);
  });

  it("handles initialize, notifications/initialized, server/discover, tools/list, tools/call, and unknown methods", async () => {
    const bridge = makeBridge();
    const url = new URL("/mcp/team/agent-tok-1", "http://localhost");

    async function post(payload: unknown): Promise<FakeResState> {
      const res = makeFakeRes();
      await handleTeamMcpRequest(
        makeFakeReq({
          method: "POST",
          url: url.pathname,
          remoteAddress: "127.0.0.1",
          body: JSON.stringify(payload),
        }),
        res.res,
        url,
        bridge,
      );
      return res;
    }

    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init.status).toBe(200);
    expect(JSON.parse(init.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "chorus-team", version: "0.1.0" },
        instructions: TEAM_TOOLS_INSTRUCTIONS,
      },
    });

    const notified = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    expect(notified.body).toBe("");

    const rootsChanged = await post({ jsonrpc: "2.0", method: "notifications/roots/list_changed" });
    expect(rootsChanged.status).toBe(202);

    const discover = await post({ jsonrpc: "2.0", id: 2, method: "server/discover" });
    expect(JSON.parse(discover.body)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { tools: bridge.listTools("agent-tok-1") },
    });

    const listed = await post({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(JSON.parse(listed.body)).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: { tools: bridge.listTools("agent-tok-1") },
    });

    expect(vi.mocked(bridge.listTools).mock.calls.map(([token]) => token)).toEqual(
      Array.from({ length: 4 }, () => "agent-tok-1"),
    );

    const called = await post({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "team_post", arguments: { text: "ready" } },
    });
    expect(JSON.parse(called.body)).toEqual({
      jsonrpc: "2.0",
      id: 4,
      result: {
        content: [{ type: "text", text: 'called team_post: {"text":"ready"}' }],
        isError: false,
      },
    });

    const unknown = await post({ jsonrpc: "2.0", id: 5, method: "resources/list" });
    expect(JSON.parse(unknown.body)).toEqual({
      jsonrpc: "2.0",
      id: 5,
      error: { code: -32601, message: "Method not found: resources/list" },
    });
  });

  it("wraps AppError and unexpected tool errors into MCP isError responses without leaking internals", async () => {
    const { logger, entries } = recordingLogger();
    const bridge: TeamBridgePort = {
      isValidToken: () => true,
      listTools: () => [],
      handleToolCall: vi
        .fn()
        .mockRejectedValueOnce(new ValidationError("bad tool args"))
        .mockRejectedValueOnce(new Error("database exploded")),
    };
    const url = new URL("/mcp/team/tok", "http://localhost");

    const res1 = makeFakeRes();
    await handleTeamMcpRequest(
      makeFakeReq({
        method: "POST",
        url: url.pathname,
        remoteAddress: "127.0.0.1",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "x" },
        }),
      }),
      res1.res,
      url,
      bridge,
      logger,
    );
    expect(JSON.parse(res1.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "bad tool args" }], isError: true },
    });

    const res2 = makeFakeRes();
    await handleTeamMcpRequest(
      makeFakeReq({
        method: "POST",
        url: url.pathname,
        remoteAddress: "127.0.0.1",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "x" },
        }),
      }),
      res2.res,
      url,
      bridge,
      logger,
    );
    expect(JSON.parse(res2.body)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "Internal tool error" }], isError: true },
    });
    expect(entries.some((entry) => entry.level === "error")).toBe(true);
  });
});
