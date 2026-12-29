import { ConflictError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { depsStub } from "@tests/support/adapterDepsStub.js";
import { CollectedStream, FakeMcpServer, toolCall } from "@tests/support/fakeMcpServer.js";

import { resultMessage, type McpNotification } from "./mcpMessages.js";
import type { McpServerCopy } from "./mcpServerCopy.js";
import { McpServerLink, type McpServerLinkOptions } from "./mcpServerLink.js";

const COPY: McpServerCopy = {
  init: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
  lists: { "tools/list": [{ name: "echo" }] },
  folder: "C:/work/notes app",
};

function aClient() {
  const told: McpNotification[] = [];
  return { told, notify: (message: McpNotification) => void told.push(message) };
}

function setUp(overrides: Partial<McpServerLinkOptions> = {}) {
  const server = new FakeMcpServer();
  const onCopy = vi.fn();
  const onAsked = vi.fn();
  const link = new McpServerLink({
    name: "notes",
    launch: () => Promise.resolve({ command: "notes", args: [], cwd: "C:/work", env: {} }),
    start: server.start,
    folder: COPY.folder,
    copy: COPY,
    keepCallsAlive: true,
    onCopy,
    onAsked,
    logger: depsStub().logger,
    ...overrides,
  });
  const call = (client: ReturnType<typeof aClient>, id: number, text: string, token?: number) => {
    const stream = new CollectedStream();
    link.relay(client, toolCall(id, text, token), stream);
    return stream;
  };
  const process = (nth = 0) => vi.waitUntil(() => server.started[nth]);
  const sentCalls = async (count: number, nth = 0) => {
    const child = await process(nth);
    await vi.waitUntil(() => child.calls().length === count);
    return child.calls();
  };
  return { server, link, call, process, sentCalls, onCopy, onAsked };
}

afterEach(() => vi.useRealTimers());

describe("McpServerLink", () => {
  it("starts the server at the first call and once for calls made together", async () => {
    const { server, link, call, sentCalls } = setUp();
    const client = aClient();
    link.attach(client);
    expect(server.started).toHaveLength(0);

    call(client, 1, "a");
    call(client, 2, "b");

    await sentCalls(2);
    expect(server.started).toHaveLength(1);
  });

  it("gives each session its own answer when both use the same ids and progress tokens", async () => {
    const { link, call, process, sentCalls } = setUp();
    const [one, two] = [aClient(), aClient()];
    link.attach(one);
    link.attach(two);

    const first = call(one, 7, "of one", 3);
    const second = call(two, 7, "of two", 3);
    const [sentOne, sentTwo] = await sentCalls(2);
    const child = await process();
    const progress = (token: unknown, message: string) => ({
      jsonrpc: "2.0" as const,
      method: "notifications/progress",
      params: { progressToken: token, progress: 1, message },
    });
    const tokenOf = (sent: typeof sentOne) =>
      (sent?.params?._meta as { progressToken: unknown }).progressToken;
    child.say(
      progress(tokenOf(sentTwo), "for two"),
      resultMessage(sentTwo?.id ?? 0, "two"),
      progress(tokenOf(sentOne), "for one"),
      resultMessage(sentOne?.id ?? 0, "one"),
    );

    await vi.waitUntil(() => first.ended && second.ended);
    expect(sentOne?.id).not.toBe(sentTwo?.id);
    expect(first.messages).toEqual([progress(3, "for one"), resultMessage(7, "one")]);
    expect(second.messages).toEqual([progress(3, "for two"), resultMessage(7, "two")]);
  });

  it("passes an error of the server on as it is", async () => {
    const { call, process, sentCalls } = setUp();
    const stream = call(aClient(), 1, "a");
    const [sent] = await sentCalls(1);
    const error = { code: -32602, message: "no such tool", data: { tool: "echo" } };
    (await process()).say({ jsonrpc: "2.0", id: sent?.id ?? 0, error });

    await vi.waitUntil(() => stream.ended);
    expect(stream.messages).toEqual([{ jsonrpc: "2.0", id: 1, error }]);
  });

  it("tells the server that a call was cancelled, by the id the server knows", async () => {
    const { link, call, process, sentCalls } = setUp();
    const client = aClient();
    const stream = call(client, 1, "a");
    const [sent] = await sentCalls(1);

    link.cancel(client, 1);

    const child = await process();
    expect(child.told("notifications/cancelled")).toEqual([
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: sent?.id } },
    ]);
    expect(stream).toMatchObject({ messages: [], ended: true });
  });

  it("takes the lists another start showed, but not over those of its own server", async () => {
    const { link, call, sentCalls } = setUp();
    const client = aClient();
    link.attach(client);
    const other = { ...COPY, lists: { "tools/list": [{ name: "other" }] } };

    link.adopt(other);

    expect(link.copy).toEqual(other);
    expect(client.told.map(({ method }) => method)).toEqual(["notifications/tools/list_changed"]);
    call(client, 1, "a");
    await sentCalls(1);
    await vi.waitUntil(() => link.copy?.lists["tools/list"]?.[0] !== other.lists["tools/list"][0]);
    link.adopt(other);
    expect(link.copy?.lists).toEqual(COPY.lists);
  });

  it("fails the open calls when the server dies, and starts it again for the next one", async () => {
    const { server, call, process, sentCalls } = setUp();
    const client = aClient();
    const lost = call(client, 1, "a");
    await sentCalls(1);
    (await process()).crash();
    await vi.waitUntil(() => lost.ended);
    expect(lost.messages).toEqual([
      { jsonrpc: "2.0", id: 1, error: expect.objectContaining({ code: -32000 }) },
    ]);

    const next = call(client, 2, "b");
    const [sent] = await sentCalls(1, 1);
    (await process(1)).say(resultMessage(sent?.id ?? 0, "again"));

    await vi.waitUntil(() => next.ended);
    expect(next.messages).toEqual([resultMessage(2, "again")]);
    expect(server.started).toHaveLength(2);
  });

  it("says why a server could not be started, and tries again at the next call", async () => {
    const launch = vi
      .fn<McpServerLinkOptions["launch"]>()
      .mockRejectedValueOnce(new ConflictError("The settings changed."))
      .mockResolvedValue({ command: "notes", args: [], cwd: "C:/work", env: {} });
    const { call, sentCalls } = setUp({ launch });
    const refused = call(aClient(), 1, "a");
    await vi.waitUntil(() => refused.ended);
    expect(refused.messages).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "The settings changed." } },
    ]);

    call(aClient(), 2, "b");
    await sentCalls(1);
  });

  it("gives up on a server that does not answer its greeting, and ends it", async () => {
    vi.useFakeTimers();
    const { server, call } = setUp();
    server.isSilent = true;
    const stream = call(aClient(), 1, "a");

    await vi.advanceTimersByTimeAsync(60_000);

    expect(stream.messages).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: 'The MCP server "notes" did not answer in time.' },
      },
    ]);
    expect(server.started[0]?.stops).toBeGreaterThan(0);
  });

  it("tells every session when the server's tools are not the saved ones", async () => {
    const { server, link, call, onCopy } = setUp();
    const [one, two] = [aClient(), aClient()];
    link.attach(one);
    link.attach(two);
    server.lists = { tools: [{ name: "echo" }, { name: "new" }] };

    call(one, 1, "a");

    await vi.waitUntil(() => two.told.length > 0);
    const changed = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };
    expect(one.told).toEqual([changed]);
    expect(two.told).toEqual([changed]);
    expect(link.copy?.lists["tools/list"]).toHaveLength(2);
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("reads the list again when the running server says that it changed", async () => {
    const { server, link, call, process, sentCalls, onCopy } = setUp();
    const client = aClient();
    link.attach(client);
    call(client, 1, "a");
    await sentCalls(1);
    await vi.waitUntil(() => onCopy.mock.calls.length === 1);
    server.lists = { tools: [{ name: "echo" }, { name: "late" }] };

    (await process()).say({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });

    await vi.waitUntil(() => client.told.length === 1);
    expect(link.copy?.lists["tools/list"]).toEqual([{ name: "echo" }, { name: "late" }]);
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("answers the questions Claude Code answers by itself, and reports them", async () => {
    const { call, process, sentCalls, onAsked } = setUp();
    call(aClient(), 1, "a");
    await sentCalls(1);
    const child = await process();
    child.say(
      { jsonrpc: "2.0", id: "r", method: "roots/list" },
      { jsonrpc: "2.0", id: "s", method: "sampling/createMessage" },
      { jsonrpc: "2.0", id: "e", method: "elicitation/create" },
      { jsonrpc: "2.0", id: "p", method: "ping" },
    );

    await vi.waitUntil(() => child.received.some((m) => "id" in m && m.id === "p"));
    const answers = child.received.filter((message) => !("method" in message));
    expect(answers).toEqual([
      resultMessage("r", { roots: [{ uri: "file:///C:/work/notes%20app" }] }),
      { jsonrpc: "2.0", id: "s", error: { code: -32601, message: "Method not found" } },
      resultMessage("e", { action: "cancel" }),
      resultMessage("p", {}),
    ]);
    expect(onAsked.mock.calls.flat()).toEqual([
      "roots/list",
      "sampling/createMessage",
      "elicitation/create",
    ]);
  });

  it("shows signs of life for a silent call, but not when the owner set a time limit", async () => {
    vi.useFakeTimers();
    const kept = setUp({ signOfLifeMs: 1_000 });
    const limited = setUp({ signOfLifeMs: 1_000, keepCallsAlive: false });
    const quiet = kept.call(aClient(), 1, "a", 9);
    const quietToo = limited.call(aClient(), 1, "a", 9);

    await vi.advanceTimersByTimeAsync(2_500);

    const sign = {
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: 9, progress: 0 },
    };
    expect(quiet.messages).toEqual([sign, sign]);
    expect(quietToo.messages).toEqual([]);
  });

  it("stops showing signs of life when a server hangs, and starts anew when it speaks", async () => {
    vi.useFakeTimers();
    const { call, server } = setUp({ signOfLifeMs: 1_000 });
    const stream = call(aClient(), 1, "a", 9);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(stream.messages).toHaveLength(25);

    const child = server.started[0];
    const progressToken = child?.calls()[0]?.id;
    const params = { progressToken, progress: 4 };
    child?.say({ jsonrpc: "2.0", method: "notifications/progress", params });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stream.messages).toHaveLength(28);
    expect(stream.messages.at(-1)).toMatchObject({ params: { progressToken: 9, progress: 4 } });
  });

  it("ends the process and every open call when it is stopped", async () => {
    const { server, link, call, sentCalls } = setUp();
    const open = call(aClient(), 1, "a");
    await sentCalls(1);

    await link.stop();
    const late = call(aClient(), 2, "b");

    await vi.waitUntil(() => late.ended);
    expect(open.ended).toBe(true);
    expect(server.started).toHaveLength(1);
    expect(server.started[0]?.stops).toBeGreaterThan(0);
  });
});
