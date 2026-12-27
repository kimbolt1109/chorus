import type { McpServerMode } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { depsStub } from "@tests/support/adapterDepsStub.js";
import {
  anOwnedServer,
  CollectedStream,
  FakeMcpServer,
  McpRecordsInMemory,
  toolCall,
} from "@tests/support/fakeMcpServer.js";

import { McpHub } from "./mcpHub.js";
import type { McpServerRecord, OwnedMcpServer } from "./mcpHubPorts.js";
import { resultMessage } from "./mcpMessages.js";

function aRecord(server: OwnedMcpServer, overrides: Partial<McpServerRecord> = {}) {
  const { id, name, scope, project, canShare, hash } = server;
  return {
    id,
    name,
    scope,
    project,
    canShare,
    hash,
    asks: null,
    unsupported: null,
    copy: {
      init: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
      lists: { "tools/list": [{ name: "echo" }] },
      folder: null,
    },
    ...overrides,
  };
}

function setUp() {
  const server = new FakeMcpServer();
  const records = new McpRecordsInMemory();
  const settings = { enabled: true, modes: {} as Record<string, McpServerMode> };
  let tokens = 0;
  const hub = new McpHub({
    records,
    start: server.start,
    settings: () => settings,
    baseUrl: () => "http://127.0.0.1:4000",
    newToken: () => `token-${(tokens += 1)}`,
    logger: depsStub().logger,
  });
  const know = (owned: OwnedMcpServer, overrides?: Partial<McpServerRecord>) =>
    records.save(aRecord(owned, overrides));
  const open = async (owned: OwnedMcpServer[], folder: string) => {
    const session = await hub.openSession(owned, folder);
    if (session === null) throw new Error("the hub is off");
    return session;
  };
  const call = (token: string, name: string, text: string) => {
    const stream = new CollectedStream();
    const endpoint = hub.endpoint(token, name);
    if (endpoint === null) throw new Error(`no ${name} for ${token}`);
    endpoint.handle(toolCall(1, text), () => stream);
    return stream;
  };
  const started = (count: number) =>
    vi.waitUntil(
      () =>
        server.started.length === count &&
        server.started.every((child) => child.calls().length > 0) &&
        server.started,
    );
  return { server, records, settings, hub, know, open, call, started };
}

describe("McpHub", () => {
  it("stands in for a server it knows, and starts nothing until a call needs it", async () => {
    const { server, hub, know, open, call, started } = setUp();
    const notes = anOwnedServer({ name: "my notes", entryOptions: { alwaysLoad: true } });
    await know(notes);

    const session = await open([notes], "C:/a");
    expect(session.entries).toEqual({
      "my notes": {
        type: "http",
        url: "http://127.0.0.1:4000/mcp/hub/token-1/my%20notes",
        alwaysLoad: true,
      },
    });
    const list = { jsonrpc: "2.0" as const, id: 1, method: "tools/list" };
    const answer = hub.endpoint("token-1", "my notes")?.handle(list, () => new CollectedStream());
    expect(answer).toEqual(resultMessage(1, { tools: [{ name: "echo" }] }));
    expect(server.started).toHaveLength(0);

    call("token-1", "my notes", "a");
    await started(1);
  });

  it("gives two sessions a server of their own, and ends only the one that closes", async () => {
    const { know, open, call, started } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    const one = await open([notes], "C:/a");
    await open([notes], "C:/b");
    call("token-1", "notes", "from one");
    call("token-2", "notes", "from two");
    const [first, second] = await started(2);

    await one.close();

    const texts = [first, second].map((child) => child?.calls().map((c) => c.params?.arguments));
    expect(texts).toEqual([[{ text: "from one" }], [{ text: "from two" }]]);
    expect(first?.stops).toBeGreaterThan(0);
    expect(second?.stops).toBe(0);
  });

  it("shares one server when the owner says so, until the last session closes", async () => {
    const { server, settings, know, open, call, started } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    settings.modes = { [notes.id]: "shared" };
    const one = await open([notes], "C:/a");
    const two = await open([notes], "C:/b");
    call("token-1", "notes", "one");
    call("token-2", "notes", "two");
    const [child] = await started(1);
    await vi.waitUntil(() => child?.calls().length === 2);
    expect(child?.launch.cwd).toBe("folder of shared");

    await one.close();
    expect(child?.stops).toBe(0);
    await two.close();
    expect(child?.stops).toBeGreaterThan(0);
    expect(server.started).toHaveLength(1);
  });

  it("does not share between sessions whose servers would run with other values", async () => {
    const { settings, know, open, call, started } = setUp();
    const mine = anOwnedServer();
    await know(mine);
    settings.modes = { [mine.id]: "shared" };
    await open([mine], "C:/a");
    await open([{ ...mine, shareKey: "another account" }], "C:/a");
    call("token-1", "notes", "one");
    call("token-2", "notes", "two");

    expect(await started(2)).toHaveLength(2);
  });

  it("never shares a project's server, whatever is asked for", async () => {
    const { settings, know, open, call, started } = setUp();
    const local = anOwnedServer({ scope: "project", project: "C:/a", canShare: false });
    await know(local);
    settings.modes = { [local.id]: "shared" };
    await open([local], "C:/a");
    await open([local], "C:/a");
    call("token-1", "notes", "one");
    call("token-2", "notes", "two");

    const children = await started(2);
    expect(children.map(({ launch }) => launch.cwd)).toEqual([
      "folder of session",
      "folder of session",
    ]);
  });

  it("leaves a server to Claude Code when it is not known, changed, unfit or set to direct", async () => {
    const { settings, know, open } = setUp();
    const servers = ["new", "changed", "unfit", "asking", "chosen", "fine"].map((name) =>
      anOwnedServer({ name, id: `user:${name}` }),
    );
    for (const server of servers.slice(1)) await know(server);
    const [unknown, changed, unfit, asking, chosen, fine] = servers as [
      OwnedMcpServer,
      OwnedMcpServer,
      OwnedMcpServer,
      OwnedMcpServer,
      OwnedMcpServer,
      OwnedMcpServer,
    ];
    await know(asking, { asks: "It asks." });
    settings.modes = { [chosen.id]: "direct" };

    const session = await open(
      [
        unknown,
        { ...changed, hash: "hash-2" },
        { ...unfit, unsupported: "In the project." },
        asking,
        chosen,
        fine,
      ],
      "C:/a",
    );

    expect(Object.keys(session.entries)).toEqual(["fine"]);
  });

  it("forgets the address of a session that closed", async () => {
    const { hub, know, open } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    const session = await open([notes], "C:/a");
    expect(hub.endpoint("token-1", "notes")).not.toBeNull();
    expect(hub.endpoint("token-1", "other")).toBeNull();
    expect(hub.endpoint("token-2", "notes")).toBeNull();

    await session.close();

    expect(hub.endpoint("token-1", "notes")).toBeNull();
  });

  it("hands nothing over when it is off or gave up", async () => {
    const { hub, settings, know } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    settings.enabled = false;
    expect(await hub.openSession([notes], "C:/a")).toBeNull();
    settings.enabled = true;
    hub.giveUp("a test");
    expect(await hub.openSession([notes], "C:/a")).toBeNull();
  });

  it("tells a session's open streams of a changed list, and ends them with the session", async () => {
    const { server, hub, know, open, call } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    const session = await open([notes], "C:/a");
    const events = new CollectedStream();
    hub.endpoint("token-1", "notes")?.listen(events);
    server.lists = { tools: [{ name: "renamed" }] };

    call("token-1", "notes", "a");

    await vi.waitUntil(() => events.messages.length === 1);
    expect(events.messages[0]).toMatchObject({ method: "notifications/tools/list_changed" });
    await session.close();
    expect(events.ended).toBe(true);
  });

  it("ends every server when Uriel closes", async () => {
    const { hub, know, open, call, started } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    await open([notes], "C:/a");
    call("token-1", "notes", "a");
    const [child] = await started(1);

    await hub.close();

    expect(child?.stops).toBeGreaterThan(0);
    expect(await hub.openSession([notes], "C:/a")).toBeNull();
  });
});

describe("getting to know a server", () => {
  it("starts it once after Claude Code ran it, and stands in from the next session on", async () => {
    const { server, records, open } = setUp();
    const notes = anOwnedServer();
    const session = await open([notes], "C:/a");
    expect(session.entries).toEqual({});
    expect(server.started).toHaveLength(0);

    session.report([notes.id]);
    await vi.waitUntil(() => records.saved.size === 1 && server.started[0]?.stops);

    expect(server.started).toHaveLength(1);
    expect(Object.keys((await open([notes], "C:/b")).entries)).toEqual(["notes"]);
  });

  it("reads a server again when its definition changed", async () => {
    const { records, server, know, open } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    const changed = { ...notes, hash: "hash-2" };
    server.lists = { tools: [{ name: "other" }] };

    (await open([changed], "C:/a")).report([notes.id]);

    await vi.waitUntil(() => records.saved.get(notes.id)?.hash === "hash-2");
    expect(records.saved.get(notes.id)?.copy?.lists["tools/list"]).toEqual([{ name: "other" }]);
  });

  it("does not start a server that Claude Code was not seen to run, or that is set to direct", async () => {
    const { server, settings, open } = setUp();
    settings.modes = { "user:chosen": "direct" };
    const session = await open(
      [anOwnedServer(), anOwnedServer({ id: "user:chosen", name: "chosen" })],
      "C:/a",
    );
    session.report(["user:chosen"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.started).toHaveLength(0);
  });

  it("keeps the reason of a server it may not start, without starting it", async () => {
    const { server, hub, open } = setUp();
    const inProject = anOwnedServer({ unsupported: "Its program is in the project folder." });
    (await open([inProject], "C:/a")).report([inProject.id]);

    const listed = await vi.waitUntil(async () => {
      const servers = await hub.list();
      return servers.length > 0 && servers;
    });
    expect(listed).toEqual([
      {
        id: "user:notes",
        name: "notes",
        scope: "user",
        project: null,
        mode: "direct",
        canShare: true,
        directReason: "Its program is in the project folder.",
      },
    ]);
    expect(server.started).toHaveLength(0);
  });

  it("learns a server in a folder where it is fit, after one where it was not", async () => {
    const { records, know, open } = setUp();
    const notes = anOwnedServer();
    await know(notes, { copy: null, unsupported: "Its program is in the project folder." });

    (await open([notes], "C:/b")).report([notes.id]);

    await vi.waitUntil(() => records.saved.get(notes.id)?.copy);
    expect(records.saved.get(notes.id)?.unsupported).toBeNull();
  });

  it("leaves a server that asks its client something to Claude Code from then on", async () => {
    const { hub, know, open, call, started } = setUp();
    const notes = anOwnedServer();
    await know(notes);
    await open([notes], "C:/a");
    call("token-1", "notes", "a");
    const [child] = await started(1);
    child?.say({ jsonrpc: "2.0", id: 1, method: "sampling/createMessage" });

    await vi.waitUntil(async () => (await hub.list())[0]?.mode === "direct");
    expect((await hub.list())[0]?.directReason).toBe("It asks Claude Code to run a model.");
    expect((await open([notes], "C:/a")).entries).toEqual({});
  });

  it("stops reading a server when the session closes whose folder it runs in", async () => {
    const { server, records, open } = setUp();
    server.isSilent = true;
    const notes = anOwnedServer();
    const session = await open([notes], "C:/a");
    session.report([notes.id]);
    const child = await vi.waitUntil(() => server.started[0]);

    await session.close();

    expect(child.stops).toBeGreaterThan(0);
    expect(records.saved.size).toBe(0);
  });
});
