import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RpcSocket } from "@tests/support/rpcSocket.js";
import { ServersOnOneFolder } from "@tests/support/sourceServer.js";

// Each server is translated from its source when it starts, which is slow on a busy PC.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

const WAIT = { timeout: 60_000, interval: 100 };

describe("servers that share a data folder", () => {
  let servers: ServersOnOneFolder;

  beforeEach(() => {
    servers = new ServersOnOneFolder();
  });

  afterEach(() => servers.remove());

  function stored<Row>(table: "threads" | "requests" | "items"): Row[] {
    const db = new DatabaseSync(join(servers.dataDir, "chorus.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare(`SELECT payload_json FROM ${table}`).all();
      return rows.map((row) => JSON.parse(String(row["payload_json"])) as Row);
    } finally {
      db.close();
    }
  }

  async function addProject(client: RpcSocket): Promise<string> {
    const folder = join(servers.root, "project");
    mkdirSync(folder);
    return (await client.call("projects.add", { path: folder })).id;
  }

  async function startChat(client: RpcSocket, projectId: string, text: string): Promise<string> {
    const thread = await client.call("threads.create", {
      projectId,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
      message: { text, attachments: [] },
    });
    return thread.id;
  }

  it("lets exactly one of two that start at the same moment run", async () => {
    const pair = [servers.start(), servers.start()];
    const ports = await Promise.all(pair.map((server) => server.ready));
    const winners = pair.filter((_, index) => ports[index] !== null);
    const losers = pair.filter((_, index) => ports[index] === null);
    expect([winners.length, losers.length]).toEqual([1, 1]);
    await expect(losers[0]?.exit).resolves.toBe(1);
    expect(losers[0]?.stderr()).toBe(
      `Uriel is already open and uses ${servers.dataDir}; quit it first, from its tray icon or in its terminal, and try again.\n`,
    );
    expect(losers[0]?.stdout()).toBe(
      '{"type":"chorus.waiting"}\n{"type":"chorus.inUse","byUriel":true}\n',
    );
    const client = await winners[0]?.connect();
    await expect(client?.call("preferences.get", {})).resolves.toMatchObject({ theme: "system" });
    client?.close();
  });

  it("leaves a waiting approval and a timer of the first one alone", async () => {
    type Request = { status: string; request: { id: string; options?: { id: string }[] } };
    const client = await servers.start().connect();
    const projectId = await addProject(client);
    const asking = await startChat(client, projectId, "show me everything");
    await expect
      .poll(() => stored<Request>("requests").map((entry) => entry.status), WAIT)
      .toEqual(["open"]);
    const waiting = await startChat(client, projectId, "hello");
    const { targets } = await client.call("timers.targets", {});
    const target = targets.find((candidate) => candidate.handle.includes(waiting));
    await client.call("timers.create", {
      message: "TIMED go on",
      targets: [target?.handle ?? ""],
      trigger: { type: "in", delayMs: 20_000 },
    });

    const second = await servers.start().ready;
    const [request] = stored<Request>("requests");
    const threads = stored<{ status: string }>("threads").map((thread) => thread.status);
    const sent = (): number =>
      stored<{ type: string }>("items").filter(
        (item) => item.type === "user_message" && JSON.stringify(item).includes("TIMED go on"),
      ).length;
    await expect.poll(sent, WAIT).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect({
      second,
      request: request?.status,
      stopped: threads.includes("stopped"),
      sent: sent(),
    }).toEqual({ second: null, request: "open", stopped: false, sent: 1 });

    const decision = { type: "option" as const, optionId: request?.request.options?.[0]?.id ?? "" };
    const requestId = request?.request.id ?? "";
    await client.call("threads.respond", { threadId: asking, requestId, decision });
    expect(stored<Request>("requests")[0]?.status).toBe("answered");
    client.close();
  });

  it("starts a server that is alone: at first, after a crash, and while the last one stops", async () => {
    const first = servers.start();
    const client = await first.connect();
    await startChat(client, await addProject(client), "hello");
    client.close();
    await first.kill();
    expect(existsSync(join(servers.dataDir, "chorus.sqlite-wal"))).toBe(true);

    const second = servers.start();
    await expect(second.ready).resolves.toBeGreaterThan(0);
    const stopped = second.shutDown();
    const third = servers.start();
    await expect(third.ready).resolves.toBeGreaterThan(0);
    await expect(stopped).resolves.toBe(0);
    await third.shutDown();

    // An antivirus program reads the files while they are being used.
    const readers = ["chorus.sqlite", "server.lock"].map((name) =>
      openSync(join(servers.dataDir, name), "r"),
    );
    const fourth = servers.start();
    await expect(fourth.ready).resolves.toBeGreaterThan(0);
    for (const reader of readers) closeSync(reader);
  });

  it("does not start beside an older Uriel, which has no lock but has the database open", async () => {
    mkdirSync(servers.dataDir, { recursive: true });
    const older = new DatabaseSync(join(servers.dataDir, "chorus.sqlite"));
    older.exec("PRAGMA journal_mode = WAL; CREATE TABLE before (id INTEGER)");
    const server = servers.start();
    const port = await server.ready;
    older.close();
    expect(port).toBeNull();
    await expect(server.exit).resolves.toBe(1);
    expect(server.stderr()).toBe(
      `An older Uriel, or another program, has ${join(servers.dataDir, "chorus.sqlite")} open; close it and try again.\n`,
    );
    expect(server.stdout()).toContain('{"type":"chorus.inUse","byUriel":false}');
  });
});
