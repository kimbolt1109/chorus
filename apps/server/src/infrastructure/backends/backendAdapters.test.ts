import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Backend } from "@/domain/backends/backendModel.js";
import type { CommandRunner } from "@/domain/backends/backendPorts.js";

import { ClaudeAdapter } from "./claudeBackendAdapter.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const SAMPLE_BACKEND: Backend = {
  id: "prof-adapter-1",
  cliId: "claude",
  name: "Adapter Proxy",
  baseUrl: "https://adapter.example.test",
  modelName: "example-model",
  authToken: "made-up-token",
  maxContextLength: 128000,
  claudeAuthMode: "auth_token",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

const NO_COMMANDS: CommandRunner = {
  run: () => Promise.resolve({ found: false, exitCode: null, stdout: "", stderr: "" }),
  launchInteractiveAuth: () => Promise.resolve({ command: "", launched: false, message: "" }),
};

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chorus-backend-adapters-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function claudeDir(): string {
  return join(home, ".claude");
}

function settingsPath(): string {
  return join(claudeDir(), "settings.json");
}

describe("backend file adapters", () => {
  it("creates the settings file when it does not exist", async () => {
    const adapter = new ClaudeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = JSON.parse(await readFile(settingsPath(), "utf8")) as {
      env: { ANTHROPIC_BASE_URL: string };
    };
    expect(doc.env.ANTHROPIC_BASE_URL).toBe(SAMPLE_BACKEND.baseUrl);
  });

  it("backs up an existing settings file once, before the first change", async () => {
    const original = JSON.stringify({ theme: "dark" }, null, 2);
    await mkdir(claudeDir(), { recursive: true });
    await writeFile(settingsPath(), original, "utf8");
    const adapter = new ClaudeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, true);

    const backups = (await readdir(claudeDir())).filter((name) => name.endsWith(".bak"));
    expect(backups).toEqual(["settings.json.switchboard.bak"]);
    expect(await readFile(join(claudeDir(), backups[0] ?? ""), "utf8")).toBe(original);
  });

  it("keeps keys it does not own", async () => {
    await mkdir(claudeDir(), { recursive: true });
    await writeFile(settingsPath(), JSON.stringify({ hooks: { x: 1 } }), "utf8");
    const adapter = new ClaudeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = JSON.parse(await readFile(settingsPath(), "utf8")) as { hooks: unknown };
    expect(doc.hooks).toEqual({ x: 1 });
  });

  it("reads a settings file that starts with a byte-order mark", async () => {
    await mkdir(claudeDir(), { recursive: true });
    await writeFile(
      settingsPath(),
      `${BYTE_ORDER_MARK}${JSON.stringify({ hooks: { x: 1 } })}`,
      "utf8",
    );
    const adapter = new ClaudeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(settingsPath(), "utf8");
    expect(text.startsWith(BYTE_ORDER_MARK)).toBe(false);
    const doc = JSON.parse(text) as { hooks: unknown };
    expect(doc.hooks).toEqual({ x: 1 });
  });

  it("restores the official account settings", async () => {
    const adapter = new ClaudeAdapter(home, NO_COMMANDS);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    await adapter.applyOfficialAccount({ claudeModel: null });

    expect(await readFile(settingsPath(), "utf8")).not.toContain(SAMPLE_BACKEND.baseUrl);
  });
});
