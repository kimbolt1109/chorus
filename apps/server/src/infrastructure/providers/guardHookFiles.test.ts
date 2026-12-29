import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { bringsGuardHook, namesGuardHook } from "./guardHookFiles.js";

const MANIFEST = ".claude-plugin/plugin.json";
const GUARD = { PreToolUse: [{ hooks: [] }] };
const OTHER = { Stop: [{ hooks: [] }] };

function plugin(files: Record<string, unknown>): string {
  const root = createTempDir("chorus-plugin-");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    const text = typeof content === "string" ? content : JSON.stringify(content);
    writeFileSync(join(root, name), text);
  }
  return root;
}

afterEach(removeTempDirs);

describe("namesGuardHook", () => {
  it("reads the file, and counts one that cannot be opened", async () => {
    const root = plugin({ "guard.toml": "[[hooks.PreToolUse]]\n", "other.json": OTHER });

    expect(await namesGuardHook(join(root, "guard.toml"))).toBe(true);
    expect(await namesGuardHook(join(root, "other.json"))).toBe(false);
    expect(await namesGuardHook(join(root, "none.json"))).toBe(false);
    expect(await namesGuardHook(root)).toBe(true);
  });
});

describe("bringsGuardHook", () => {
  it.each<[string, Record<string, unknown>]>([
    ["in its hooks file", { "hooks/hooks.json": { hooks: GUARD } }],
    ["written into its manifest", { [MANIFEST]: { name: "x", hooks: GUARD } }],
    ["in a file its manifest names", { [MANIFEST]: { hooks: "./more.json" }, "more.json": GUARD }],
    [
      "in one of several",
      { [MANIFEST]: { hooks: [OTHER, "./more.json"] }, "more.json": { hooks: GUARD } },
    ],
    [
      "in a program that adds hooks",
      {
        "hooks/hooks.json": { modules: ["./register.js"] },
        "hooks/register.js": "export const register = (on) => on('tool.call', stop);",
      },
    ],
  ])("finds one %s", async (_where, files) => {
    expect(await bringsGuardHook(plugin(files), MANIFEST)).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ["without hooks", { [MANIFEST]: { name: "x", description: "Explains PreToolUse." } }],
    ["with hooks for other moments", { "hooks/hooks.json": { hooks: OTHER } }],
    [
      "with a program for the screen",
      {
        "hooks/hooks.json": { modules: ["./register.js"] },
        "hooks/register.js": "export const register = (on) => on('ui.render', draw);",
      },
    ],
    ["that is not on the disk", {}],
  ])("finds none in a plugin %s", async (_which, files) => {
    expect(await bringsGuardHook(plugin(files), MANIFEST)).toBe(false);
  });

  it("counts a hooks file that cannot be opened as one", async () => {
    const root = plugin({ "hooks/hooks.json/held": "" });

    expect(await bringsGuardHook(root, MANIFEST)).toBe(true);
  });
});
