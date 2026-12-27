import { describe, expect, it, vi } from "vitest";

import { anOwnedServer, CollectedStream } from "@tests/support/fakeMcpServer.js";
import { hubRig } from "@tests/support/mcpHubRig.js";

import type { OwnedMcpServer } from "./mcpHubPorts.js";
import { resultMessage } from "./mcpMessages.js";

describe("McpHub", () => {
  it("stands in for a server it knows, and starts nothing until a call needs it", async () => {
    const { server, hub, know, open, call, started } = hubRig();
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
    const { know, open, call, started } = hubRig();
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
    const { server, settings, know, open, call, started } = hubRig();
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

  it("cancels what a closing session asked of a shared server, and nothing else", async () => {
    const { settings, know, open, call, started } = hubRig();
    const notes = anOwnedServer();
    await know(notes);
    settings.modes = { [notes.id]: "shared" };
    const one = await open([notes], "C:/a");
    await open([notes], "C:/b");
    const asked = [call("token-1", "notes", "one"), call("token-2", "notes", "two")];
    const [child] = await started(1);
    await vi.waitUntil(() => child?.calls().length === 2);
    const [first, second] = child?.calls() ?? [];

    await one.close();

    expect(child?.told("notifications/cancelled")).toMatchObject([
      { params: { requestId: first?.id } },
    ]);
    expect(asked.map(({ ended }) => ended)).toEqual([true, false]);
    if (second !== undefined) child?.say(resultMessage(second.id, { content: [] }));
    await vi.waitUntil(() => asked[1]?.ended);
    expect(asked[1]?.messages).toEqual([resultMessage(1, { content: [] })]);
  });

  it("does not share between sessions whose servers would run with other values", async () => {
    const { settings, know, open, call, started } = hubRig();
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
    const { settings, know, open, call, started } = hubRig();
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
    const { settings, know, open } = hubRig();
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
    await know(asking, { place: null, asks: "It asks." });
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
    const { hub, know, open } = hubRig();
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
    const { hub, settings, know } = hubRig();
    const notes = anOwnedServer();
    await know(notes);
    settings.enabled = false;
    expect(await hub.openSession([notes], "C:/a")).toBeNull();
    settings.enabled = true;
    hub.giveUp("a test");
    expect(await hub.openSession([notes], "C:/a")).toBeNull();
  });

  it("tells a session's open streams of a changed list, and ends them with the session", async () => {
    const { server, hub, know, open, call } = hubRig();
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
    const { hub, know, open, call, started } = hubRig();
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
