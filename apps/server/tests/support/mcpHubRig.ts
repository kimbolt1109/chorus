import type { McpServerMode } from "@chorus/core";
import { vi } from "vitest";

import { McpHub } from "@/domain/mcpHub/mcpHub.js";
import type { McpServerRecord, OwnedMcpServer } from "@/domain/mcpHub/mcpHubPorts.js";

import { depsStub } from "./adapterDepsStub.js";
import { CollectedStream, FakeMcpServer, McpRecordsInMemory, toolCall } from "./fakeMcpServer.js";

/** What the hub keeps of a server that has one tool. */
function aRecord(server: OwnedMcpServer, overrides: Partial<McpServerRecord> = {}) {
  const { id, name, scope, project, canShare, hash, place } = server;
  return {
    id,
    name,
    scope,
    project,
    canShare,
    hash,
    place,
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

/** A hub whose servers are fakes, and which the test tells what it knows already. */
export function hubRig() {
  const server = new FakeMcpServer();
  const records = new McpRecordsInMemory();
  const settings = { enabled: true, modes: {} as Record<string, McpServerMode> };
  const clock = { now: 0 };
  let tokens = 0;
  const hub = new McpHub({
    records,
    start: server.start,
    settings: () => settings,
    baseUrl: () => "http://127.0.0.1:4000",
    newToken: () => `token-${(tokens += 1)}`,
    logger: depsStub().logger,
    settleMs: 1,
    now: () => clock.now,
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
  return { server, records, settings, clock, hub, know, open, call, started };
}
