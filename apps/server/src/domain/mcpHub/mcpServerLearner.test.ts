import { describe, expect, it, vi } from "vitest";

import { anOwnedServer, CollectedStream } from "@tests/support/fakeMcpServer.js";
import { hubRig } from "@tests/support/mcpHubRig.js";

import type { McpHub } from "./mcpHub.js";
import type { OwnedMcpServer } from "./mcpHubPorts.js";

describe("getting to know a server", () => {
  it("starts it once after Claude Code ran it, and stands in from the next session on", async () => {
    const { server, records, open } = hubRig();
    const notes = anOwnedServer();
    const session = await open([notes], "C:/a");
    expect(session.entries).toEqual({});
    expect(server.started).toHaveLength(0);

    session.report([notes.id]);
    await vi.waitUntil(() => records.all.length === 1 && server.started[0]?.stops);

    expect(server.started).toHaveLength(1);
    expect(Object.keys((await open([notes], "C:/b")).entries)).toEqual(["notes"]);
  });

  it("reads a server again when its definition changed", async () => {
    const { records, server, know, open } = hubRig();
    const notes = anOwnedServer();
    await know(notes);
    const changed = { ...notes, hash: "hash-2" };
    server.lists = { tools: [{ name: "other" }] };

    (await open([changed], "C:/a")).report([notes.id]);

    await vi.waitUntil(() => records.all[0]?.hash === "hash-2");
    expect(records.all[0]?.copy?.lists["tools/list"]).toEqual([{ name: "other" }]);
  });

  it("does not start a server that Claude Code was not seen to run, or that is set to direct", async () => {
    const { server, settings, open } = hubRig();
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
    const { server, hub, open } = hubRig();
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

  it("keeps what it knows of a server when it is unfit in another folder of the same place", async () => {
    const { hub, records, know, open } = hubRig();
    const notes = anOwnedServer();
    await know(notes);
    const unfit = { ...notes, unsupported: "Its program is in the project folder." };
    (await open([unfit], "C:/a")).report([notes.id]);
    await vi.waitUntil(() => records.all[0]?.unsupported);

    expect(Object.keys((await open([notes], "C:/a")).entries)).toEqual(["notes"]);
    expect(await hub.list()).toMatchObject([{ mode: "private", directReason: null }]);
  });

  it("learns a server in a folder where it is fit, after one where it was not", async () => {
    const { hub, know, open } = hubRig();
    const notes = anOwnedServer();
    await know(notes, { copy: null, unsupported: "Its program is in the project folder." });
    expect((await hub.list())[0]?.mode).toBe("direct");
    const elsewhere = { ...notes, place: "C:/b" };

    (await open([elsewhere], "C:/b")).report([notes.id]);

    await vi.waitUntil(async () => (await hub.list())[0]?.mode === "private");
    expect(await hub.list()).toMatchObject([{ id: notes.id, directReason: null }]);
  });

  it("leaves a server that asks its client something to Claude Code from then on", async () => {
    const { hub, know, open, call, started } = hubRig();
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
    const { server, records, open } = hubRig();
    server.isSilent = true;
    const notes = anOwnedServer();
    const session = await open([notes], "C:/a");
    session.report([notes.id]);
    const child = await vi.waitUntil(() => server.started[0]);

    await session.close();

    expect(child.stops).toBeGreaterThan(0);
    expect(records.all).toEqual([]);
  });

  it("leaves a server that would not start alone for ten minutes", async () => {
    const { clock, open } = hubRig();
    const launch = vi.fn(() => Promise.reject(new Error("no such program")));
    const broken = anOwnedServer({ launch });
    const tryIt = async () => {
      (await open([broken], "C:/a")).report([broken.id]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    await tryIt();
    expect(launch).toHaveBeenCalledTimes(1);

    clock.now += 9 * 60_000;
    await tryIt();
    expect(launch).toHaveBeenCalledTimes(1);
    clock.now += 2 * 60_000;
    await tryIt();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("leaves a server that sends channel messages to Claude Code, in every project", async () => {
    const { server, hub, open } = hubRig();
    const chat = anOwnedServer();
    server.init = {
      ...server.init,
      capabilities: { tools: {}, experimental: { "claude/channel": {} } },
    };
    (await open([chat], "C:/a")).report([chat.id]);
    await vi.waitUntil(async () => (await hub.list())[0]?.mode === "direct");

    expect((await hub.list())[0]?.directReason).toContain("sends messages");
    for (const place of ["C:/a", "C:/b"]) {
      const session = await open([{ ...chat, place }], place);
      expect(session.entries).toEqual({});
      session.report([chat.id]);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.started).toHaveLength(1);
  });
});

describe("keeping what is known of a server right", () => {
  const toolsOf = (hub: McpHub, token: string) => {
    const list = { jsonrpc: "2.0" as const, id: 1, method: "tools/list" };
    const answer = hub.endpoint(token, "notes")?.handle(list, () => new CollectedStream());
    return (answer as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  };
  /** Opens a session in which Claude Code runs the server itself, and waits until it is known. */
  const teach = async (
    { server, records, open }: ReturnType<typeof hubRig>,
    owned: OwnedMcpServer,
  ) => {
    const [before, started] = [records.all[0], server.started.length];
    const session = await open([owned], owned.place);
    expect(session.entries).toEqual({});
    session.report([owned.id]);
    await vi.waitUntil(() => records.all[0] !== before && server.started[started]?.stops);
    await session.close();
  };

  it("does not give one project the tools the server has in another", async () => {
    const rig = hubRig();
    const inA = anOwnedServer();
    const inB = { ...inA, place: "C:/b" };
    rig.server.lists = { tools: [{ name: "of a" }] };
    await teach(rig, inA);
    rig.server.lists = { tools: [{ name: "of b" }] };
    await teach(rig, inB);

    await rig.open([inA], "C:/a");
    await rig.open([inB], "C:/b");

    expect(toolsOf(rig.hub, "token-3")).toEqual(["of a"]);
    expect(toolsOf(rig.hub, "token-4")).toEqual(["of b"]);
    expect(await rig.hub.list()).toHaveLength(1);
  });

  it("knows two definitions of a server side by side, as two branches may have them", async () => {
    const rig = hubRig();
    const [one, two] = [anOwnedServer(), anOwnedServer({ hash: "hash-2" })];
    await teach(rig, one);
    await teach(rig, two);

    for (const server of [one, two, one]) {
      expect(Object.keys((await rig.open([server], "C:/a")).entries)).toEqual(["notes"]);
    }
    expect(rig.server.started).toHaveLength(2);
  });

  it("reads a server again when a value of its variables changed", async () => {
    const rig = hubRig();
    const notes = anOwnedServer();
    await teach(rig, notes);
    const changed = { ...notes, valuesKey: "values-2" };
    rig.server.lists = { tools: [{ name: "echo" }, { name: "issues" }] };
    await teach(rig, changed);

    await rig.open([changed], "C:/a");
    expect(toolsOf(rig.hub, "token-3")).toEqual(["echo", "issues"]);
  });

  it("learns that a value does not matter, so accounts that take turns both use the copy", async () => {
    const rig = hubRig();
    const [one, two] = [anOwnedServer(), anOwnedServer({ valuesKey: "values-2" })];
    await teach(rig, one);
    await teach(rig, two);

    for (const server of [one, two, one, two]) {
      expect(Object.keys((await rig.open([server], "C:/a")).entries)).toEqual(["notes"]);
    }
    expect(rig.server.started).toHaveLength(2);
  });

  it("looks again in the background at what it knows from before it was started", async () => {
    const { server, hub, know, open } = hubRig();
    const notes = anOwnedServer();
    await know(notes);
    server.lists = { tools: [{ name: "new" }] };
    const session = await open([notes], "C:/a");
    await open([notes], "C:/a");
    const events = new CollectedStream();
    hub.endpoint("token-1", "notes")?.listen(events);
    expect(toolsOf(hub, "token-1")).toEqual(["echo"]);
    expect(server.started).toHaveLength(0);

    session.report([]);

    await vi.waitUntil(() => events.messages.length === 1 && server.started[0]?.stops);
    expect(events.messages[0]).toMatchObject({ method: "notifications/tools/list_changed" });
    expect(toolsOf(hub, "token-1")).toEqual(["new"]);
    expect(toolsOf(hub, "token-2")).toEqual(["new"]);
    (await open([notes], "C:/a")).report([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.started).toHaveLength(1);
  });

  it("looks again after a day", async () => {
    const rig = hubRig();
    const notes = anOwnedServer();
    await teach(rig, notes);
    rig.clock.now += 25 * 60 * 60_000;

    (await rig.open([notes], "C:/a")).report([]);

    await vi.waitUntil(() => rig.server.started.length === 2);
  });

  it("gives a shared server the tools it has outside every project", async () => {
    const rig = hubRig();
    const { server, settings, hub, know, open } = rig;
    const notes = anOwnedServer();
    await know(notes);
    settings.modes = { [notes.id]: "shared" };
    server.lists = { tools: [{ name: "everywhere" }] };
    const session = await open([notes], "C:/a");

    session.report([]);

    await vi.waitUntil(() => toolsOf(hub, "token-1")[0] === "everywhere");
    expect(server.started[0]?.launch.cwd).toBe("folder of shared");
    await open([{ ...notes, place: "C:/b" }], "C:/b");
    expect(toolsOf(hub, "token-2")).toEqual(["everywhere"]);
  });
});
