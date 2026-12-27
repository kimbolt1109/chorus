import { once } from "node:events";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";
import { McpServerFiles } from "@/infrastructure/mcpHub/mcpServerFiles.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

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
  rpc.close();
  await app.close();
  removeTempDirs();
});

describe("the MCP servers in createChorusApp", () => {
  it("lists what Uriel knows, with the mode the owner chose", async () => {
    await new McpServerFiles(join(dir, "data", "mcp-servers")).save({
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
    });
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
});
