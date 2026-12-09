import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpEndpointProber } from "./httpEndpointProber.js";

const TOKEN = "synthetic-probe-token-77";

interface Seen {
  url: string;
  headers: IncomingHttpHeaders;
}

let server: Server;
let origin: string;
let seen: Seen[];
let respond: (url: string) => { status: number; delayMs?: number };

beforeEach(async () => {
  seen = [];
  respond = () => ({ status: 200 });
  server = createServer((request, response) => {
    seen.push({ url: request.url ?? "", headers: request.headers });
    const { status, delayMs } = respond(request.url ?? "");
    setTimeout(() => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end("{}");
    }, delayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("HttpEndpointProber", () => {
  it("reports a reachable, authenticated endpoint and sends the token as a bearer", async () => {
    const result = await new HttpEndpointProber().testConnection({
      cliId: "codex",
      baseUrl: `${origin}/v1/`,
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      endpointTested: `${origin}/v1/models`,
    });
    expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  it("asks Claude-style endpoints for /v1/models with the version header", async () => {
    await new HttpEndpointProber().testConnection({
      cliId: "claude",
      baseUrl: `${origin}/anthropic`,
      authToken: TOKEN,
      modelName: "m",
      claudeAuthMode: "auth_token",
    });

    expect(seen[0]?.url).toBe("/anthropic/v1/models");
    expect(seen[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  it("sends the token as x-api-key when the Claude backend uses an API key", async () => {
    await new HttpEndpointProber().testConnection({
      cliId: "claude",
      baseUrl: origin,
      authToken: TOKEN,
      modelName: "m",
      claudeAuthMode: "api_key",
    });

    expect(seen[0]?.headers["x-api-key"]).toBe(TOKEN);
    expect(seen[0]?.headers["authorization"]).toBeUndefined();
  });

  it("says the token was rejected on 401 without repeating it", async () => {
    respond = () => ({ status: 401 });

    const result = await new HttpEndpointProber().testConnection({
      cliId: "opencode",
      baseUrl: origin,
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({ ok: false, statusCode: 401 });
    expect(result.message).toContain("rejected");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("treats a missing model list as a reachable host", async () => {
    respond = () => ({ status: 404 });

    const result = await new HttpEndpointProber().testConnection({
      cliId: "qwen",
      baseUrl: origin,
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({ ok: true, statusCode: 404 });
  });

  it("fails on a server error", async () => {
    respond = () => ({ status: 500 });

    const result = await new HttpEndpointProber().testConnection({
      cliId: "qwen",
      baseUrl: origin,
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({
      ok: false,
      statusCode: 500,
      message: "Endpoint returned HTTP 500.",
    });
  });

  it("gives up after the timeout and says so", async () => {
    respond = () => ({ status: 200, delayMs: 1_000 });

    const result = await new HttpEndpointProber({ timeoutMs: 50 }).testConnection({
      cliId: "codex",
      baseUrl: origin,
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({ ok: false, statusCode: null });
    expect(result.message).toContain("did not answer in time");
  });

  it("reports an unreachable address as a failed connection", async () => {
    const result = await new HttpEndpointProber({ timeoutMs: 2_000 }).testConnection({
      cliId: "codex",
      baseUrl: "http://127.0.0.1:1",
      authToken: TOKEN,
      modelName: "m",
    });

    expect(result).toMatchObject({ ok: false, statusCode: null });
    expect(result.message).toMatch(/^Connection failed:/);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
