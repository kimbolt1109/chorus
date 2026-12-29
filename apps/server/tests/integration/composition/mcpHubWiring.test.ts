import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { McpHub } from "@/domain/mcpHub/mcpHub.js";
import type { McpHubSession, McpServerRecord } from "@/domain/mcpHub/mcpHubPorts.js";
import { createChorusApp, type ChorusApp } from "@/index.js";
import { McpServerFiles } from "@/infrastructure/mcpHub/mcpServerFiles.js";
import { anOwnedServer, toolCall } from "@tests/support/fakeMcpServer.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";
import { stdioMcpServer } from "@tests/support/stdioMcpServer.js";

const SESSION_TOKEN = "mcp-hub-wiring-session-token-00000";

let dir: string;
let app: ChorusApp;
let rpc: RpcSocket;
let base: string;

beforeEach(async () => {
  dir = createTempDir("uriel mcp wiring ");
  mkdirSync(join(dir, "home"));
  app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir: join(dir, "data"),
      logLevel: "error",
      sessionToken: SESSION_TOKEN,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: { TEMP: dir },
    },
    homeDir: join(dir, "home"),
    startBackgroundWork: false,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  rpc = new RpcSocket(`ws://${base}/ws?token=${SESSION_TOKEN}`);
  await rpc.ready();
});
afterEach(async () => {
  vi.restoreAllMocks();
  rpc.close();
  await app.close();
  removeTempDirs();
});

const KNOWN: McpServerRecord = {
  id: "user:notes",
  name: "notes",
  scope: "user",
  project: null,
  canShare: true,
  hash: "abc",
  place: "C:/work",
  asks: null,
  unsupported: null,
  copy: { init: {}, lists: { "tools/list": [] }, folder: null },
};
const know = () => new McpServerFiles(join(dir, "data", "mcp-servers")).save(KNOWN);

/** Opens a session on the app's own hub, as the Claude adapter does, without a Claude Code. */
async function openSession(pidFile: string): Promise<McpHubSession> {
  await know();
  const lookUp = vi.spyOn(McpHub.prototype, "endpoint");
  await fetch(`http://${base}/mcp/hub/guess/notes`, { method: "POST" });
  const hub = lookUp.mock.contexts[0] as McpHub;
  const [flag = "", source = ""] = stdioMcpServer.args;
  const noted = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`;
  const notes = anOwnedServer({
    hash: KNOWN.hash,
    place: "C:/work",
    launch: () =>
      Promise.resolve({
        command: stdioMcpServer.command,
        args: [flag, noted + source],
        cwd: dir,
        env: { SystemRoot: process.env.SystemRoot },
      }),
  });
  const session = await hub.openSession([notes], dir);
  if (session === null) throw new Error("the hub is off");
  return session;
}

const post = (url: string, message: object) =>
  fetch(url, { method: "POST", body: JSON.stringify(message) });

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the MCP servers in createChorusApp", () => {
  it("lists what Uriel knows, with the mode the owner chose", async () => {
    await know();
    expect((await rpc.call("mcpServers.list", {})).servers).toMatchObject([
      { id: "user:notes", mode: "private", canShare: true, directReason: null },
    ]);

    await rpc.call("preferences.update", { patch: { mcpServerModes: { "user:notes": "shared" } } });

    expect((await rpc.call("mcpServers.list", {})).servers).toMatchObject([{ mode: "shared" }]);
  });

  it("answers the hub's address itself, and with nothing for a token it never gave", async () => {
    const answer = await fetch(`http://${base}/mcp/hub/guess/notes`, { method: "POST" });
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ error: "not_found" });
  });

  it("does not have them on the listener for other devices, even with the right token", async () => {
    const session = await openSession(join(dir, "pid"));
    const url = session.entries.notes?.url ?? "";
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect((await post(url, list)).status).toBe(200);

    const port = await freePort();
    await rpc.call("preferences.update", {
      patch: { remote: { enabled: true, host: "127.0.0.1", port } },
    });

    const remote = url.replace(base, `127.0.0.1:${port}`);
    expect((await post(remote, list)).status).toBe(404);
    expect((await post(url, list)).status).toBe(200);
  });

  it("ends a server that still runs when the app closes", async () => {
    const pidFile = join(dir, "pid");
    const session = await openSession(pidFile);
    const answer = await post(session.entries.notes?.url ?? "", toolCall(1, "hello"));
    expect(await answer.text()).toContain("hello");
    expect(existsSync(pidFile)).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(isAlive(pid)).toBe(true);

    await app.close();

    expect(isAlive(pid)).toBe(false);
  });
});
