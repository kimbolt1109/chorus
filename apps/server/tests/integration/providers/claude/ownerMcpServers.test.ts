import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { OpenSessionOptions } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { McpHubPort, McpHubSession, OwnedMcpServer } from "@/domain/mcpHub/mcpHubPorts.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { answeringCli } from "@tests/support/answeringCli.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

import { profile } from "./replaySession.js";

const ENTRY = { type: "http" as const, url: "http://127.0.0.1:4000/mcp/hub/token/notes" };

let home: string;
let close: ReturnType<typeof vi.fn<McpHubSession["close"]>>;
let openSession: ReturnType<typeof vi.fn<McpHubPort["openSession"]>>;
let started: { args: string[]; mcp: unknown }[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "uriel-owner-mcp-"));
  mkdirSync(join(home, "work"));
  const mcpServers = { notes: { command: "notes" } };
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers }));
  started = [];
  close = vi.fn<McpHubSession["close"]>(() => Promise.resolve());
  openSession = vi.fn<McpHubPort["openSession"]>(() =>
    Promise.resolve({ entries: { notes: ENTRY }, report: vi.fn(), close }),
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function open(options: Partial<OpenSessionOptions> = {}, startFails = false) {
  const adapter = createClaudeAdapter(profile({ lean: false }), {
    ...depsStub(),
    dataDir: home,
    env: { USERPROFILE: home, HOME: home, ProgramFiles: home },
    mcpHub: { isOn: () => true, openSession, giveUp: vi.fn() },
    spawn: ({ command, args }) => {
      if (command.endsWith("reg.exe")) return answeringCli("", 1);
      const at = args.indexOf("--mcp-config");
      const file = at < 0 ? null : readFileSync(args[at + 1] ?? "", "utf8");
      started.push({ args, mcp: file === null ? null : JSON.parse(file) });
      if (startFails) throw new Error("no process");
      return new ScriptedClaude();
    },
  });
  const cwd = join(home, "work");
  return adapter.open({ cwd, model: { model: "haiku" }, mode: "plan", ...options });
}

describe("the owner's MCP servers in a Claude session", () => {
  it("are replaced by name, and everything else stays as the owner set it up", async () => {
    const session = await open();

    const [servers, folder] = openSession.mock.calls[0] as [OwnedMcpServer[], string];
    expect(servers.map(({ id }) => id)).toEqual(["user:notes"]);
    expect(folder).toBe(join(home, "work"));
    expect(started[0]?.mcp).toEqual({ mcpServers: { notes: ENTRY } });
    expect(started[0]?.args).not.toContain("--strict-mcp-config");

    expect(close).not.toHaveBeenCalled();
    await session.close();
    expect(close).toHaveBeenCalled();
  });

  it("stand beside the servers Uriel gives the session itself", async () => {
    const chorus = {
      name: "chorus",
      transport: "http" as const,
      url: "http://127.0.0.1:4000/mcp/team",
      headers: {},
    };
    const session = await open({ mcpServers: [chorus] });
    expect(started[0]?.mcp).toMatchObject({
      mcpServers: { notes: ENTRY, chorus: { url: chorus.url } },
    });
    await session.close();
  });

  it("are not read for a lean session, which has none", async () => {
    const session = await open({ lean: true });
    expect(openSession).not.toHaveBeenCalled();
    expect(started[0]?.args).toContain("--strict-mcp-config");
    expect(started[0]?.mcp).toEqual({ mcpServers: {} });
    await session.close();
  });

  it("are left out of a light session, where only the project's are replaced", async () => {
    const theirs = { command: "theirs" };
    writeFileSync(join(home, "work", ".mcp.json"), JSON.stringify({ mcpServers: { theirs } }));
    const mcpServers = { notes: { command: "notes" } };
    const work = { mcpServers: { here: { command: "here" } } };
    const projects = { [join(home, "work").replaceAll("\\", "/")]: work };
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers, projects }));
    openSession.mockResolvedValue({ entries: { theirs: ENTRY }, report: vi.fn(), close });

    const light = { lean: true, keepUserSettings: true, keepProjectServers: true };
    const session = await open(light);

    const [servers] = openSession.mock.calls[0] as [OwnedMcpServer[], string];
    expect(servers.map(({ name, scope }) => [name, scope])).toEqual([
      ["here", "local"],
      ["theirs", "project"],
    ]);
    // An entry under the name of the owner's server would bring it back.
    expect(started.map(({ mcp }) => mcp)).toEqual([{ mcpServers: { theirs: ENTRY } }]);
    // Read from the live session to tell when a thread that was switched needs a new one.
    expect(session.capabilities.lightThreads).toBe("keepsProject");
    await session.close();
  });

  it("are let go when Claude Code does not start", async () => {
    await expect(open({}, true)).rejects.toThrow();
    expect(close).toHaveBeenCalled();
  });
});
