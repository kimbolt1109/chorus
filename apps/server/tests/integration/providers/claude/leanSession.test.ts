import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { OpenSessionOptions } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

import { profile } from "./replaySession.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chorus-claude-lean-"));
  mkdirSync(join(home, ".claude"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({ enabledPlugins: { "tools@shop": true } }),
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** The arguments a session would start the CLI with; no process is started. */
async function argsFor(
  options: Partial<OpenSessionOptions>,
  { lean = false }: { lean?: boolean } = {},
): Promise<string[]> {
  let args: string[] = [];
  const adapter = createClaudeAdapter(profile({ lean }), {
    ...depsStub(),
    dataDir: home,
    env: { USERPROFILE: home, HOME: home },
    spawn: (launch) => {
      args = launch.args;
      throw new Error("no process in this test");
    },
  });
  const opening = adapter.open({ cwd: home, model: { model: "haiku" }, mode: "plan", ...options });
  await expect(opening).rejects.toThrow();
  return args;
}

const settingsOf = (args: string[]): unknown => {
  const at = args.indexOf("--settings");
  return at === -1 ? undefined : JSON.parse(args[at + 1] ?? "");
};

describe("a lean Claude session that keeps the user's settings", () => {
  const SEAT = { lean: true, disableHooks: true, keepUserSettings: true };

  // Their permission rules, and the backend "Use everywhere" writes, are in the settings.
  it("loads them, without the user's plugins, hooks and MCP servers", async () => {
    const args = await argsFor(SEAT);

    expect(args).not.toContain("--setting-sources");
    expect(args).toContain("--strict-mcp-config");
    expect(settingsOf(args)).toEqual({
      disableAllHooks: true,
      enabledPlugins: { "tools@shop": false },
    });
  });

  it("still leaves them out when the owner made the whole profile lean", async () => {
    const args = await argsFor(SEAT, { lean: true });

    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(settingsOf(args)).toEqual({ disableAllHooks: true });
  });

  it("changes nothing for other sessions", async () => {
    const lean = await argsFor({ lean: true });
    expect(lean[lean.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(settingsOf(lean)).toBeUndefined();

    const full = await argsFor({ keepUserSettings: true });
    expect(full).not.toContain("--strict-mcp-config");
    expect(settingsOf(full)).toBeUndefined();
  });
});
