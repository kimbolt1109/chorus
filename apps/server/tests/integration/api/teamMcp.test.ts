import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { TEAM_TOOLS_INSTRUCTIONS } from "@/domain/teams/teamTools.js";

import { startApiTestHarness, type ApiTestHarness } from "./testHarness.js";

describe("Team MCP HTTP bridge route (ADR 009)", () => {
  let harness: ApiTestHarness | null = null;

  afterEach(async () => {
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  it("answers 404 JSON on /.well-known/oauth-protected-resource and subpaths", async () => {
    harness = await startApiTestHarness();

    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp/team/team-agent-secret",
    ]) {
      const res = await fetch(`${harness.baseUrl}${path}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("completes the full Streamable HTTP MCP flow on /mcp/team/<agentToken>", async () => {
    harness = await startApiTestHarness();
    const endpoint = `${harness.baseUrl}/mcp/team/team-agent-secret`;

    async function postMcp(body: unknown) {
      return fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    // 1. agy sends server/discover first
    const discoverRes = await postMcp({ jsonrpc: "2.0", id: 1, method: "server/discover" });
    expect(discoverRes.status).toBe(200);
    expect(await discoverRes.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { tools: [expect.objectContaining({ name: "team_post" })] },
    });

    // 2. initialize
    const initRes = await postMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "chorus-team", version: "0.1.0" },
        instructions: TEAM_TOOLS_INSTRUCTIONS,
      },
    });

    // 3. notifications/initialized -> 202 empty body
    const initNotif = await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(initNotif.status).toBe(202);
    expect(await initNotif.text()).toBe("");

    // 4. tools/list
    const listRes = await postMcp({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 3,
      result: { tools: [expect.objectContaining({ name: "team_post" })] },
    });

    // 5. tools/call
    const callRes = await postMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "team_post", arguments: { to: "all", text: "task done" } },
    });
    expect(callRes.status).toBe(200);
    expect(await callRes.json()).toEqual({
      jsonrpc: "2.0",
      id: 4,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              token: "team-agent-secret",
              name: "team_post",
              args: { to: "all", text: "task done" },
            }),
          },
        ],
        isError: false,
      },
    });

    // 6. unknown method -> -32601
    const unknownRes = await postMcp({ jsonrpc: "2.0", id: 5, method: "prompts/list" });
    expect(unknownRes.status).toBe(200);
    expect(await unknownRes.json()).toEqual({
      jsonrpc: "2.0",
      id: 5,
      error: { code: -32601, message: "Method not found: prompts/list" },
    });

    // 7. GET -> 405, DELETE -> 204
    expect((await fetch(endpoint, { method: "GET" })).status).toBe(405);
    expect((await fetch(endpoint, { method: "DELETE" })).status).toBe(204);
  });

  it("returns 404 for invalid or missing agent tokens on /mcp/team/*", async () => {
    harness = await startApiTestHarness();

    const invalid = await fetch(`${harness.baseUrl}/mcp/team/not-a-valid-token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(invalid.status).toBe(404);

    const empty = await fetch(`${harness.baseUrl}/mcp/team/`, { method: "POST" });
    expect(empty.status).toBe(404);
  });

  it("returns 404 when a /mcp/team/<token> request arrives from a non-loopback remote address", async () => {
    harness = await startApiTestHarness();

    const req = new EventEmitter() as IncomingMessage;
    req.method = "POST";
    req.url = "/mcp/team/team-agent-secret";
    req.headers = { "content-type": "application/json" };
    (req as unknown as { socket: { remoteAddress: string } }).socket = {
      remoteAddress: "192.168.1.99",
    };

    const result = await new Promise<{ status: number; body: string }>((resolve) => {
      let status = 0;
      const fakeRes = {
        headersSent: false,
        writeHead(code: number) {
          fakeRes.headersSent = true;
          status = code;
          return fakeRes;
        },
        end(chunk?: Buffer | string) {
          const body =
            chunk === undefined ? "" : typeof chunk === "string" ? chunk : chunk.toString("utf8");
          resolve({ status, body });
          return fakeRes;
        },
      };

      harness!.http.server.emit("request", req, fakeRes as unknown as ServerResponse);
    });

    expect(result.status).toBe(404);
    expect(JSON.parse(result.body)).toEqual({ error: "not_found" });
    expect(harness.teamBridge.isValidToken).not.toHaveBeenCalled();
  });
});
