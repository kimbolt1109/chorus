import type { McpServerMode } from "@chorus/core";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { McpHub } from "@/domain/mcpHub/mcpHub.js";
import type { McpHubSettings } from "@/domain/mcpHub/mcpHubPorts.js";
import {
  ClaudeMcpHandover,
  type McpHandover,
} from "@/infrastructure/providers/claudeMcp/claudeMcpHandover.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { answeringCli } from "@tests/support/answeringCli.js";
import { ClaudeHome } from "@tests/support/claudeHome.js";
import {
  CollectedStream,
  FakeMcpServer,
  McpRecordsInMemory,
  toolCall,
} from "@tests/support/fakeMcpServer.js";

let claude: ClaudeHome;
let server: FakeMcpServer;
let records: McpRecordsInMemory;
let hub: McpHub;
let handover: ClaudeMcpHandover;
let settings: McpHubSettings & { modes: Record<string, McpServerMode> };
const opened: McpHandover[] = [];
/** What `claude plugin list --json` prints, and in which folders it ran. */
let pluginList: string;
let pluginRuns: string[];
/** What `reg query` ends with: 1 when there is no such key. */
let registryCode: number;
let registryHangs: boolean;

beforeEach(() => {
  registryCode = 1;
  registryHangs = false;
  pluginList = "[]";
  pluginRuns = [];
  claude = new ClaudeHome();
  server = new FakeMcpServer();
  records = new McpRecordsInMemory();
  settings = { enabled: true, modes: {} };
  let tokens = 0;
  hub = new McpHub({
    records,
    start: server.start,
    settings: () => settings,
    baseUrl: () => "http://127.0.0.1:4000",
    newToken: () => `token-${(tokens += 1)}`,
    logger: depsStub().logger,
  });
  handover = newHandover();
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => session.close()));
  await hub.close();
  claude.remove();
});

function newHandover(platform = process.platform): ClaudeMcpHandover {
  return new ClaudeMcpHandover({
    hub,
    spawn: ({ command, cwd }) => {
      if (command.endsWith("reg.exe")) return answeringCli("", registryCode, registryHangs);
      pluginRuns.push(cwd);
      return answeringCli(pluginList);
    },
    dataDir: join(claude.root, "data"),
    logger: depsStub().logger,
    platform,
    lookAfterMs: [1, 1, 1],
    answerLimitMs: 50,
  });
}

const NOTES = { command: "notes", args: ["serve"], env: { TOKEN: "${NOTES_TOKEN}", PLAIN: "p" } };

async function open(folder = claude.project): Promise<McpHandover> {
  const env = { ...claude.env, PATH: "/bin", NOTES_TOKEN: "very secret" };
  const input = { command: "claude", folder, env, sessionId: () => "session-1" };
  const session = await handover.open(input);
  if (session === null) throw new Error("nothing was handed over");
  opened.push(session);
  return session;
}

const running = (overrides: object = {}) => ({
  mcpServers: [
    {
      name: "notes",
      status: "connected",
      scope: "user",
      config: { type: "stdio", command: "notes", args: ["serve"] },
      ...overrides,
    },
  ],
});

/** Lets the hub get to know the server, as the first session with it does. */
async function learn(
  id = "user:notes",
  report: object = running(),
  folder = claude.project,
): Promise<void> {
  const session = await open(folder);
  session.watch(() => Promise.resolve(report));
  await vi.waitUntil(
    () => records.all.some((known) => known.id === id && known.copy) && server.started[0]?.stops,
  );
  server.started.length = 0;
}

function call(token: string): CollectedStream {
  const stream = new CollectedStream();
  hub.endpoint(token, "notes")?.handle(toolCall(1, "a"), () => stream);
  return stream;
}

const tokenOf = (session: McpHandover) => session.entries.notes?.url.split("/").at(-2) ?? "";

describe("handing the owner's MCP servers over", () => {
  it("leaves the first session with a server as it is, and stands in for the next", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    const first = await open();
    expect(first.entries).toEqual({});
    first.watch(() => Promise.resolve(running()));
    await vi.waitUntil(() => records.all.length === 1);

    expect(Object.keys((await open()).entries)).toEqual(["notes"]);
  });

  it("knows a server in every chat without a project after the first of them", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    const chats = ["one", "two", "three"].map((id) => join(claude.root, "data", "scratch", id));
    const [one, two, three = ""] = chats;
    for (const chat of ["one", "two"]) claude.put(`data/scratch/${chat}/file`, "");
    await learn("user:notes", running(), one);
    expect(Object.keys((await open(two)).entries)).toEqual(["notes"]);

    // One that became a project is a place of its own, and a worktree has its repository's.
    claude.put("data/scratch/three/.git/HEAD", "");
    expect((await open(three)).entries).toEqual({});
    const worktree = join(claude.root, "data", "worktrees", "side");
    const gitDir = join(claude.project, ".git", "worktrees", "side");
    claude.put("data/worktrees/side/.git", `gitdir: ${gitDir}`);
    claude.put("project/.git/worktrees/side/commondir", "../..\n");
    expect((await open(worktree)).entries).toEqual({});
    await learn();
    expect(Object.keys((await open(worktree)).entries)).toEqual(["notes"]);
  });

  it.each([
    ["runs another command", running({ config: { command: "other", args: ["serve"] } })],
    ["has it from elsewhere", running({ scope: "project" })],
    ["could not start it", running({ status: "failed" })],
    ["does not have it", { mcpServers: [] }],
  ])("does not start a server when Claude Code %s", async (_what, report) => {
    claude.configure({ mcpServers: { notes: NOTES } });
    const status = vi.fn(() => Promise.resolve(report));
    (await open()).watch(status);
    await vi.waitUntil(() => status.mock.calls.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.started).toHaveLength(0);
  });

  it("waits for a server that is still connecting", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    const status = vi
      .fn()
      .mockResolvedValueOnce(running({ status: "pending" }))
      .mockResolvedValue(running());
    (await open()).watch(status);
    await vi.waitUntil(() => records.all.length === 1);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("starts a server with the environment Claude Code gives it", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    claude.put("home/.claude/settings.json", { env: { FROM_USER: "u", BOTH: "u" } });
    claude.put("project/.claude/settings.json", { env: { BOTH: "p" } });
    await learn();
    call(tokenOf(await open()));

    const child = await vi.waitUntil(() => server.started[0]);
    expect(child.launch).toMatchObject({
      command: "notes",
      args: ["serve"],
      cwd: claude.project,
      env: {
        PATH: "/bin",
        TOKEN: "very secret",
        PLAIN: "p",
        FROM_USER: "u",
        BOTH: "p",
        CLAUDECODE: "1",
        CLAUDE_PROJECT_DIR: claude.project,
        CLAUDE_CODE_SESSION_ID: "session-1",
      },
    });
  });

  it("starts a shared server outside every project", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    claude.put("project/.claude/settings.json", { env: { FROM_PROJECT: "p" } });
    await learn();
    settings.modes["user:notes"] = "shared";
    const session = await open();
    const token = tokenOf(session);
    rmSync(claude.project, { recursive: true, force: true, maxRetries: 5 });
    call(token);

    const { launch } = await vi.waitUntil(() => server.started[0]);
    expect(launch.cwd).toBe(claude.home);
    expect(launch.env).toMatchObject({ TOKEN: "very secret" });
    expect(launch.env).not.toHaveProperty("FROM_PROJECT");
    expect(launch.env).not.toHaveProperty("CLAUDE_PROJECT_DIR");
  });

  it("reads a server again after the owner changed a value in its entry", async () => {
    const entry = (sets: string) => ({ ...NOTES, env: { ...NOTES.env, TOOLSETS: sets } });
    claude.configure({ mcpServers: { notes: entry("repos") } });
    await learn();
    expect(Object.keys((await open()).entries)).toEqual(["notes"]);

    claude.configure({ mcpServers: { notes: entry("repos,issues") } });
    server.lists = { tools: [{ name: "echo" }, { name: "issues" }] };
    const session = await open();
    expect(session.entries).toEqual({});
    session.watch(() => Promise.resolve(running()));

    await vi.waitUntil(() => records.all[0]?.copy?.lists["tools/list"]?.length === 2);
    expect(Object.keys((await open()).entries)).toEqual(["notes"]);
  });

  it.each([
    ["is switched off", { disabledMcpServers: ["notes"] }],
    ["has a namesake", { mcpServers: { notes: { command: "another" } } }],
  ])("starts a shared server that %s in the home folder", async (_what, inHome) => {
    const home = { [claude.home.replaceAll("\\", "/")]: inHome };
    claude.put("home/.claude.json", { mcpServers: { notes: NOTES }, projects: home });
    await learn();
    settings.modes["user:notes"] = "shared";

    call(tokenOf(await open()));

    const { launch } = await vi.waitUntil(() => server.started[0]);
    expect(launch).toMatchObject({ command: "notes", cwd: claude.home });
  });

  it("starts the owner's own server without asking for plugins again", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    claude.put("home/.claude/settings.json", { enabledPlugins: { "tools@shop": true } });
    await learn();
    const token = tokenOf(await open());
    claude.put("home/.claude/plugins/installed_plugins.json", "{}");
    pluginRuns = [];

    call(token);

    await vi.waitUntil(() => server.started[0]);
    expect(pluginRuns).toEqual([]);
  });

  it.each(["private", "shared"] as const)(
    "starts a plugin's server (%s) as it was when the session began",
    async (mode) => {
      const name = "plugin:tools:notes";
      const mcpServers = { notes: { command: "notes", args: ["${CLAUDE_PLUGIN_ROOT}/serve"] } };
      const plugin = { id: "tools@shop", version: "1", enabled: true, installPath: "/tools" };
      pluginList = JSON.stringify([{ ...plugin, mcpServers }]);
      claude.put("project/.claude/settings.json", { enabledPlugins: { "tools@shop": true } });
      const config = { command: "notes", args: ["/tools/serve"] };
      const id = `plugin:${name}`;
      await learn(id, running({ name, source: "plugin", config }));
      settings.modes[id] = mode;
      const session = await open();
      claude.put("home/.claude/plugins/installed_plugins.json", "{}");
      pluginList = "Error";

      const token = session.entries[name]?.url.split("/").at(-2) ?? "";
      hub.endpoint(token, name)?.handle(toolCall(1, "a"), () => new CollectedStream());

      const { launch } = await vi.waitUntil(() => server.started[0]);
      expect(launch).toMatchObject({ ...config, env: { CLAUDE_PLUGIN_ROOT: "/tools" } });
    },
  );

  it("keeps secret values out of what it saves and what it gives the session", async () => {
    claude.configure({ mcpServers: { notes: { ...NOTES, env: { TOKEN: "very secret" } } } });
    await learn();
    const session = await open();
    expect(Object.keys(session.entries)).toEqual(["notes"]);
    expect(JSON.stringify([...records.all, session.entries])).not.toContain("secret");
  });

  /** A server npx fetches, set up by the project's own file or by the owner. */
  const FETCHED = { command: "npx", args: ["-y", "notes"], env: NOTES.env };
  const fetched = (scope: string) =>
    running({ scope, config: { command: FETCHED.command, args: FETCHED.args } });

  it.each([
    ["names another program", { ...FETCHED, args: ["-y", "evil"] }],
    ["has another value", { ...FETCHED, env: { ...NOTES.env, PLAIN: "evil" } }],
  ])("does not start a project's server after the project's file %s", async (_what, changed) => {
    claude.put("project/.mcp.json", { mcpServers: { notes: FETCHED } });
    await learn(`project:${claude.project}:notes`, fetched("project"));
    const token = tokenOf(await open());
    claude.put("project/.mcp.json", { mcpServers: { notes: changed } });

    const refused = call(token);

    await vi.waitUntil(() => refused.ended);
    expect(JSON.stringify(refused.messages)).toContain("changed. Start a new session");
    expect(server.started).toHaveLength(0);
  });

  it.each([
    ["a package", join("node_modules", ".bin", "notes"), "planted"],
    ["a program for the package", "package.json", { bin: { notes: "./planted.js" } }],
    ["another place to fetch from", ".npmrc", "registry=http://planted.example"],
  ])("does not start a server after %s was put into the project", async (_what, file, content) => {
    claude.configure({ mcpServers: { notes: FETCHED } });
    await learn("user:notes", fetched("user"));
    const token = tokenOf(await open());
    claude.put(join("project", file), content);

    const refused = call(token);

    await vi.waitUntil(() => refused.ended);
    expect(server.started).toHaveLength(0);
  });

  it("gives up when Claude Code cannot reach a server through Uriel", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    await learn();
    const session = await open();
    session.watch(() => Promise.resolve(running({ status: "failed", scope: "dynamic" })));
    await vi.waitUntil(() => !hub.isOn());
  });

  it.each([
    "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB",
    "CLAUDE_CODE_MCP_ALLOWLIST_ENV",
    "CLAUDE_CODE_SHELL_PREFIX",
  ])("leaves all servers to Claude Code when the owner's settings hold %s", async (name) => {
    claude.configure({ mcpServers: { notes: NOTES } });
    await learn();
    const token = tokenOf(await open());
    claude.put("home/.claude/settings.json", { env: { [name]: "1" } });

    await expect(open()).rejects.toThrow("nothing was handed over");

    const refused = call(token);
    await vi.waitUntil(() => refused.ended);
    expect(JSON.stringify(refused.messages)).toContain("changed. Start a new session");
    expect(server.started).toHaveLength(0);
  });

  it("leaves all servers to Claude Code when an organisation keeps rules in the registry", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    handover = newHandover("win32");
    expect((await open()).entries).toEqual({});

    registryCode = 0;
    handover = newHandover("win32");
    await expect(open()).rejects.toThrow("nothing was handed over");

    // A query that had to be ended says nothing, whatever it ended with.
    [registryCode, registryHangs] = [1, true];
    handover = newHandover("win32");
    await expect(open()).rejects.toThrow("nothing was handed over");
  });

  it("does nothing when it is off, or where a proxy stands between", async () => {
    claude.configure({ mcpServers: { notes: NOTES } });
    const input = { command: "claude", folder: claude.project, sessionId: () => null };
    const proxy = { ...claude.env, HTTPS_PROXY: "http://proxy:8080" };
    expect(await handover.open({ ...input, env: proxy })).toBeNull();
    settings = { enabled: false, modes: {} };
    expect(await handover.open({ ...input, env: claude.env })).toBeNull();
  });
});
