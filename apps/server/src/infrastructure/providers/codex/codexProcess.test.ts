import process from "node:process";
import { dirname, join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { expect, it } from "vitest";

import { codexArgs, resolveCodexBinary } from "./codexProcess.js";

const profile: ProviderProfile = {
  id: "codex",
  label: "Codex",
  kind: "codex",
  binaryPath: process.execPath,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 1,
};

it("prefers an explicitly configured native binary and rejects script launchers", () => {
  expect(resolveCodexBinary(profile, { PATH: "" })).toBe(process.execPath);
  for (const extension of ["cmd", "bat", "ps1"]) {
    expect(
      resolveCodexBinary(
        { ...profile, binaryPath: join(dirname(process.execPath), `codex.${extension}`) },
        {},
      ),
    ).toBeNull();
  }
  expect(resolveCodexBinary({ ...profile, binaryPath: "codex" }, {})).toBeNull();
});

it("turns off notify and uses only the researched lean feature arguments", () => {
  expect(codexArgs(false)).toEqual(["app-server", "-c", "notify=[]"]);
  expect(codexArgs(true)).toEqual([
    "app-server",
    "-c",
    "notify=[]",
    "--disable",
    "hooks",
    "--disable",
    "plugins",
    "--disable",
    "apps",
    "--disable",
    "computer_use",
    "--disable",
    "browser_use",
    "--disable",
    "in_app_browser",
  ]);
});

it("disables only MCP server names that can be passed as bare override keys", () => {
  const names = [
    "codegraph",
    "a-b_2",
    "team.dev",
    'quoted "key"',
    "a\\b",
    "review team",
    "hé",
    "ends\n",
    "",
  ];
  expect(codexArgs(false, names)).toEqual(codexArgs(false));
  expect(codexArgs(true, names)).toEqual([
    ...codexArgs(true),
    "-c",
    "mcp_servers.codegraph.enabled=false",
    "-c",
    "mcp_servers.a-b_2.enabled=false",
  ]);
});
