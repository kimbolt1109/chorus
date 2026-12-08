import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { AppError, ValidationError } from "@chorus/core";
import {
  UniversalTerminalAdapter,
  formatTerminalTitle,
  parseUniversalHandle,
  universalHandle,
} from "./universalTerminal.js";

const helperPath = "C:\\does-not-exist\\win-console-helper.exe";

describe("universal handles", () => {
  it("round-trips a pid", () => {
    expect(universalHandle(4242)).toBe("universal:4242");
    expect(parseUniversalHandle("universal:4242")).toBe(4242);
  });

  it("rejects orca handles and malformed universal handles", () => {
    expect(parseUniversalHandle("term_123")).toBeUndefined();
    expect(parseUniversalHandle("universal:")).toBeUndefined();
    expect(parseUniversalHandle("universal:0")).toBeUndefined();
    expect(parseUniversalHandle("universal:-1")).toBeUndefined();
    expect(parseUniversalHandle("universal:abc")).toBeUndefined();
  });
});

describe("UniversalTerminalAdapter", () => {
  it("maps helper output into terminal info and marks the launching console", async () => {
    const adapter = new UniversalTerminalAdapter({
      helperPath,
      currentShellPid: 900,
      runHelper: async () =>
        JSON.stringify({
          terminals: [
            {
              pid: 100,
              title: "  Windows Terminal tab  ",
              shell: "cmd.exe",
              host: "Windows Terminal",
              pids: [100, 200],
            },
            {
              pid: 300,
              title: "",
              shell: "pwsh.exe",
              host: "Windows Terminal",
              pids: [900, 300],
            },
          ],
        }),
    });

    const terminals = await adapter.listTerminals();

    expect(terminals).toHaveLength(2);
    expect(terminals[0]).toMatchObject({
      handle: "universal:100",
      title: "Windows Terminal tab",
      project: "Universal terminals",
      agentIdentity: "cmd.exe",
      connected: true,
      isCurrent: false,
      source: "universal",
    });
    expect(terminals[1]).toMatchObject({
      handle: "universal:300",
      title: "pwsh.exe",
      isCurrent: true,
    });
  });

  it("drops malformed rows instead of failing the whole list", async () => {
    const adapter = new UniversalTerminalAdapter({
      helperPath,
      runHelper: async () =>
        JSON.stringify({
          terminals: [
            { pid: 0, title: "bad", shell: "cmd.exe", host: "Console", pids: [] },
            { pid: 55, title: "ok", shell: "cmd.exe", host: "Console", pids: [55] },
          ],
        }),
    });

    const terminals = await adapter.listTerminals();
    expect(terminals.map((terminal) => terminal.handle)).toEqual(["universal:55"]);
  });

  it("wraps invalid helper output", async () => {
    const adapter = new UniversalTerminalAdapter({ helperPath, runHelper: async () => "not json" });
    await expect(adapter.listTerminals()).rejects.toBeInstanceOf(AppError);
  });

  it("writes the message to a UTF-8 file for the helper and cleans it up", async () => {
    let seenPath: string | undefined;
    let seenContents: string | undefined;
    const adapter = new UniversalTerminalAdapter({
      helperPath,
      runHelper: async (args) => {
        expect(args[0]).toBe("send");
        expect(args[1]).toBe("77");
        seenPath = args[2];
        seenContents = fs.readFileSync(args[2]!, "utf8");
        return "";
      },
    });

    await adapter.sendMessage("universal:77", "line one\nline two");

    expect(seenContents).toBe("line one\nline two");
    expect(seenPath).toBeDefined();
    expect(fs.existsSync(seenPath!)).toBe(false);
  });

  it("rejects a handle that is not a universal terminal", async () => {
    const adapter = new UniversalTerminalAdapter({ helperPath, runHelper: async () => "" });
    await expect(adapter.sendMessage("term_abc", "hello")).rejects.toBeInstanceOf(ValidationError);
  });

  it("groups terminals by real PEB project folder, detects agents, and replaces stale titles", async () => {
    const adapter = new UniversalTerminalAdapter({
      helperPath,
      runHelper: async () =>
        JSON.stringify({
          terminals: [
            {
              pid: 7384,
              title: "C:\\Windows\\System32\\cmd.exe - agy  --dangerously-skip-permissions",
              shell: "cmd.exe",
              host: "Windows Terminal",
              agent: "agy",
              cwd: "C:\\Users\\user\\orca\\projects\\orca messages",
              preview: "Ready for prompt",
              isFocused: true,
              pids: [7384, 15256],
            },
            {
              pid: 15512,
              title: "Resume latest Claude session | small",
              shell: "cmd.exe",
              host: "Windows Terminal",
              agent: "codex",
              cwd: "C:\\Side projects\\small",
              pids: [15512, 21432],
            },
          ],
        }),
    });

    const terminals = await adapter.listTerminals();
    expect(terminals).toHaveLength(2);
    expect(terminals[0]).toMatchObject({
      handle: "universal:7384",
      project: "orca messages",
      worktreePath: "C:\\Users\\user\\orca\\projects\\orca messages",
      agentIdentity: "agy",
      title: "agy · orca messages",
      preview: "Ready for prompt",
      isCurrent: true,
      isFocused: true,
    });
    expect(terminals[1]).toMatchObject({
      handle: "universal:15512",
      project: "small",
      agentIdentity: "codex",
      title: "codex (small)",
      isCurrent: false,
    });
  });

  it("updates currentShellPid dynamically and focuses a terminal via the helper", async () => {
    const calls: Array<readonly string[]> = [];
    const adapter = new UniversalTerminalAdapter({
      helperPath,
      runHelper: async (args) => {
        calls.push(args);
        if (args[0] === "list") {
          return JSON.stringify({
            terminals: [
              { pid: 100, title: "A", shell: "cmd.exe", host: "Console", pids: [100] },
              { pid: 200, title: "B", shell: "cmd.exe", host: "Console", pids: [200] },
            ],
          });
        }
        return "";
      },
    });

    adapter.setCurrentShellPid(200);
    const list = await adapter.listTerminals();
    expect(list.find((t) => t.handle === "universal:200")?.isCurrent).toBe(true);
    expect(list.find((t) => t.handle === "universal:100")?.isCurrent).toBe(false);

    await adapter.focusTerminal("universal:200");
    expect(calls[calls.length - 1]).toEqual(["focus", "200"]);
  });

  it("reports missing helper with rebuild guidance on ENOENT", async () => {
    const adapter = new UniversalTerminalAdapter({ helperPath });
    await expect(adapter.listTerminals()).rejects.toThrow(/rebuild with `npm run build`/);
  });
});

describe("formatTerminalTitle", () => {
  it("strips Windows shell prefix and disambiguates generic agent titles by project", () => {
    expect(
      formatTerminalTitle(
        "C:\\Windows\\System32\\cmd.exe - agy  --dangerously-skip-permissions",
        "agy",
        "cmd.exe",
        "Trim",
      ),
    ).toBe("agy · Trim");
  });

  it("replaces stale titles from a different agent", () => {
    expect(
      formatTerminalTitle("Resume latest Claude session | small", "codex", "cmd.exe", "small"),
    ).toBe("codex (small)");
  });

  it("does not wipe real titles containing agent substrings inside other words", () => {
    expect(
      formatTerminalTitle("Trim strategy review | geminixPrize", "claude", "cmd.exe", "Trim"),
    ).toBe("Trim strategy review | geminixPrize");
  });
});
