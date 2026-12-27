import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ClaudeOwnedServer } from "@/infrastructure/providers/claudeMcp/claudeOwnedServers.js";
import { ClaudeHome } from "@tests/support/claudeHome.js";

let claude: ClaudeHome;
beforeEach(() => {
  claude = new ClaudeHome();
});
afterEach(() => claude.remove());

const tool = (command: string, more: object = {}) => ({ command, args: ["serve"], ...more });
const summary = (servers: ClaudeOwnedServer[] | null) =>
  servers?.map(({ name, scope, command }) => `${scope} ${name} ${command}`).sort();
async function only(folder?: string): Promise<ClaudeOwnedServer> {
  const servers = await claude.read(folder);
  if (servers?.length !== 1 || servers[0] === undefined) throw new Error("expected one server");
  return servers[0];
}

describe("the servers Claude Code would start", () => {
  it("come from the local, the project and the user settings, in this order", async () => {
    claude.configure(
      { mcpServers: { a: tool("user-a"), b: tool("user-b"), c: tool("user-c") } },
      { mcpServers: { a: tool("local-a") } },
    );
    claude.put("project/.mcp.json", { mcpServers: { a: tool("project-a"), b: tool("project-b") } });

    expect(summary(await claude.read())).toEqual([
      "local a local-a",
      "project b project-b",
      "user c user-c",
    ]);
  });

  it("include those of the folders above, the nearest first", async () => {
    claude.put(".mcp.json", { mcpServers: { a: tool("above-a"), b: tool("above-b") } });
    claude.put("project/.mcp.json", { mcpServers: { a: tool("project-a") } });
    const inner = join(claude.project, "packages", "one");
    mkdirSync(inner, { recursive: true });

    expect(summary(await claude.read(inner))).toEqual(["project a project-a", "project b above-b"]);
  });

  it("leave out what the owner rejected or switched off, and what is not a program", async () => {
    claude.configure(
      { mcpServers: { off: tool("off"), web: { type: "http", url: "https://example.com" } } },
      { disabledMcpServers: ["off"], disabledMcpjsonServers: ["rejected"] },
    );
    claude.put("project/.mcp.json", {
      mcpServers: { rejected: tool("a"), inSettings: tool("b"), odd: tool("c", { env: { N: 5 } }) },
    });
    claude.put("project/.claude/settings.local.json", { disabledMcpjsonServers: ["inSettings"] });

    expect(await claude.read()).toEqual([]);
  });

  it("are read from files with a byte order mark, as Windows editors write them", async () => {
    const written = (server: string) =>
      "\ufeff" + JSON.stringify({ mcpServers: { [server]: tool(server) } });
    claude.put("home/.claude.json", written("a"));
    claude.put("project/.mcp.json", written("b"));

    expect(summary(await claude.read())).toEqual(["project b b", "user a a"]);
  });

  it("come from the file older versions wrote as long as it is there", async () => {
    claude.configure({ mcpServers: { a: tool("a") } });
    claude.put("home/.claude/.config.json", { mcpServers: { old: tool("old") } });

    expect(summary(await claude.read())).toEqual(["user old old"]);
  });

  it("are those of the main repository in a worktree", async () => {
    claude.configure({}, { mcpServers: { a: tool("local-a") } });
    const gitDir = join(claude.project, ".git", "worktrees", "side");
    claude.put("project/.git/worktrees/side/commondir", "../..\n");
    claude.put("side/.git", `gitdir: ${gitDir}\n`);

    const inWorktree = await only(join(claude.root, "side"));
    expect(inWorktree.id).toBe((await only()).id);
    expect(inWorktree.project).toBe(claude.project);
  });

  it("work in the same place in every worktree, and in another one in each folder", async () => {
    claude.configure({ mcpServers: { a: tool("a") } });
    const gitDir = join(claude.project, ".git", "worktrees", "side");
    claude.put("project/.git/worktrees/side/commondir", "../..\n");
    claude.put("side/.git", `gitdir: ${gitDir}\n`);
    for (const folder of ["project", "side", "plain"]) claude.put(`${folder}/app/file`, "");
    const placeOf = async (folder: string) => (await only(join(claude.root, folder))).place;

    expect(await placeOf("side")).toBe(claude.project);
    expect(await placeOf("side/app")).toBe(join(claude.project, "app"));
    expect(await placeOf("project/app")).toBe(join(claude.project, "app"));
    expect(await placeOf("plain/app")).toBe(join(claude.root, "plain", "app"));
  });

  it("are left alone where the owner or an organisation keeps rules about servers", async () => {
    claude.configure({ mcpServers: { a: tool("a") } });
    expect(await claude.read()).toHaveLength(1);
    claude.put("home/.claude/settings.json", { deniedMcpServers: [{ serverName: "x" }] });
    expect(await claude.read()).toBeNull();
    claude.put("home/.claude/settings.json", {});
    claude.put("home/.claude/remote-settings.json", {});
    expect(await claude.read()).toBeNull();
  });
});

describe("a server's description", () => {
  it("has its variables filled in, and neither shows nor compares secret values", async () => {
    claude.env = { ...claude.env, TOOL_HOME: "/opt/tool" };
    const entry = (token: string) => ({
      command: "${TOOL_HOME}/bin/tool",
      args: ["--port", "${PORT:-1}"],
      env: { TOKEN: token },
    });
    claude.configure({ mcpServers: { a: entry("secret one") } });
    const before = await only();
    claude.configure({ mcpServers: { a: entry("secret two") } });
    const after = await only();

    expect(before).toMatchObject({ command: "/opt/tool/bin/tool", args: ["--port", "1"] });
    expect(after.hash).toBe(before.hash);
    expect(after.shareKey).not.toBe(before.shareKey);
    expect(after.valuesKey).not.toBe(before.valuesKey);
  });

  it("tells a changed value that only the arguments use, but not another worktree", async () => {
    claude.configure({ mcpServers: { a: tool("a", { args: ["--sets", "${SETS}"] }) } });
    claude.env = { ...claude.env, SETS: "repos" };
    const before = await only();
    claude.env = { ...claude.env, SETS: "issues" };
    const after = await only();

    expect(after.hash).toBe(before.hash);
    expect(after.valuesKey).not.toBe(before.valuesKey);
    expect((await only(join(claude.root, "elsewhere"))).valuesKey).toBe(after.valuesKey);
  });

  it("tells changed values also when they come from elsewhere", async () => {
    claude.configure({ mcpServers: { a: tool("a", { env: { SETS: "${SETS}" } }) } });
    const keys = new Set([(await only()).valuesKey]);
    claude.env = { ...claude.env, SETS: "repos" };
    keys.add((await only()).valuesKey);
    claude.put("project/.claude/settings.json", { env: { MORE: "issues" } });
    keys.add((await only()).valuesKey);
    claude.put("home/.claude/settings.json", { env: { MORE: "none" } });
    keys.add((await only()).valuesKey);
    expect(keys.size).toBe(4);
    expect((await only()).valuesKey).toBe([...keys].at(-1));
  });

  it("changes with the command, the arguments and the names of the variables", async () => {
    const hashes = new Set<string>();
    for (const entry of [
      { command: "a", args: ["1"] },
      { command: "a", args: ["2"] },
      { command: "b", args: ["1"] },
      { command: "a", args: ["1"], env: { KEY: "x" } },
    ]) {
      claude.configure({ mcpServers: { a: entry } });
      hashes.add((await only()).hash);
    }
    expect(hashes.size).toBe(4);
  });

  it("keeps the settings that also count for a server over HTTP", async () => {
    claude.configure({ mcpServers: { a: tool("a", { timeout: 9000, alwaysLoad: true }) } });
    expect(await only()).toMatchObject({
      entryOptions: { timeout: 9000, alwaysLoad: true },
      mayKeepCallsAlive: false,
      unsupported: null,
    });
  });

  it("can be shared only outside a project", async () => {
    claude.configure({ mcpServers: { a: tool("a") } });
    expect(await only()).toMatchObject({ id: "user:a", project: null, canShare: true });
    claude.configure({}, { mcpServers: { a: tool("a") } });
    expect(await only()).toMatchObject({ project: claude.project, canShare: false });
  });

  it("belongs to the account whose settings folder it is in", async () => {
    const second = join(claude.root, "second");
    claude.put("second/.claude.json", { mcpServers: { a: tool("a") } });
    claude.env = { ...claude.env, CLAUDE_CONFIG_DIR: second };
    expect((await only()).id).toBe(`user:${second}:a`);
  });
});

describe("a server Claude Code has to start itself", () => {
  const unsupported = async (entry: object) => {
    claude.configure({ mcpServers: { a: entry } });
    return (await only()).unsupported;
  };

  it("has settings Uriel does not know, or a program in the working folder", async () => {
    claude.put("project/tools/server.mjs", "");
    claude.put("project/module.py", "");
    claude.put("project/node_modules/@scope/server/package.json", "{}");
    const inProject = expect.stringContaining("project folder") as string;

    expect(await unsupported(tool("a", { oauth: {} }))).toContain("does not know");
    expect(await unsupported(tool("./tool"))).toContain("inside the working folder");
    expect(await unsupported({ command: "node", args: ["tools/server.mjs"] })).toEqual(inProject);
    expect(await unsupported({ command: "python", args: ["-m", "module"] })).toEqual(inProject);
    expect(await unsupported({ command: "npx", args: ["-y", "@scope/server@1.2"] })).toEqual(
      inProject,
    );
    expect(await unsupported({ command: "npm", args: ["run", "mcp"] })).toEqual(inProject);
    expect(await unsupported({ command: "npx", args: ["-y", "@scope/other"] })).toBeNull();
    expect(await unsupported({ command: "tool", args: [claude.project, "."] })).toBeNull();
  });

  it("has a program in the project that only its variables lead to", async () => {
    claude.put("project/src/theirs.py", "");
    const entry = { command: "uvx", args: ["theirs"], env: { PYTHONPATH: "${LIBRARY:-src}" } };
    expect(await unsupported(entry)).toContain("project folder");
    claude.env = { ...claude.env, LIBRARY: join(claude.root, "library") };
    expect(await unsupported(entry)).toBeNull();
  });

  it("is brought by the project, unless its program plainly comes from elsewhere", async () => {
    const inProject = async (scope: "local" | "project", entry: object) => {
      const mcpServers = { a: entry };
      claude.configure({}, scope === "local" ? { mcpServers } : {});
      claude.put("project/.mcp.json", scope === "project" ? { mcpServers } : {});
      return (await only()).unsupported;
    };
    for (const scope of ["local", "project"] as const) {
      expect(await inProject(scope, tool("a"))).toContain("cannot tell");
      expect(await inProject(scope, { command: "npx", args: ["-y", "a"] })).toBeNull();
      expect(await inProject(scope, tool(join(claude.root, "a.exe")))).toBeNull();
    }
  });

  it("is brought a second time by a plugin", async () => {
    claude.configure({ mcpServers: { mine: tool("same"), other: tool("other") } });
    const plugin = {
      name: "plugin:tools:theirs",
      entry: tool("same"),
      root: "/r",
      data: "/d",
      version: "1",
    };
    const servers = await claude.read(claude.project, [plugin]);
    expect(servers?.map(({ name, unsupported: why }) => [name, why !== null])).toEqual([
      ["mine", true],
      ["other", false],
      ["plugin:tools:theirs", true],
    ]);
  });
});
