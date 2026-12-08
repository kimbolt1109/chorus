import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Backend } from "@/domain/backends/backendModel.js";
import type { CommandResult, CommandRunner } from "@/domain/backends/backendPorts.js";

import { QwenAdapter } from "./qwenBackendAdapter.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const SAMPLE_BACKEND: Backend = {
  id: "prof-qwen-1",
  cliId: "qwen",
  name: "Qwen Proxy",
  baseUrl: "https://qwen.example.test/v1",
  modelName: "example-qwen-model",
  authToken: "made-up-qwen-token",
  maxContextLength: 32000,
  qwenProtocol: "openai",
  qwenAuthType: "bearer",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

const EXISTING_SETTINGS = {
  theme: "dark",
  model: { name: "official-model", extra: 1 },
  security: { auth: { selectedType: "qwen-oauth" } },
  mcpServers: { docs: { command: "docs-server" } },
};

function commandRunner(answers: Record<string, Partial<CommandResult>>): CommandRunner {
  return {
    run: (_command, args) =>
      Promise.resolve({
        found: true,
        exitCode: 0,
        stdout: "",
        stderr: "",
        ...answers[args.join(" ")],
      }),
    launchInteractiveAuth: (title, commandLine) =>
      Promise.resolve({ command: commandLine, launched: true, message: title }),
  };
}

const NO_COMMANDS: CommandRunner = {
  run: () => Promise.resolve({ found: false, exitCode: null, stdout: "", stderr: "" }),
  launchInteractiveAuth: () => Promise.resolve({ command: "", launched: false, message: "" }),
};

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chorus-qwen-adapter-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function qwenDir(): string {
  return join(home, ".qwen");
}

function settingsPath(): string {
  return join(qwenDir(), "settings.json");
}

async function seedSettings(content: string): Promise<void> {
  await mkdir(qwenDir(), { recursive: true });
  await writeFile(settingsPath(), content, "utf8");
}

async function readSettings(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(settingsPath(), "utf8")) as Record<string, unknown>;
}

describe("QwenAdapter", () => {
  it("creates the settings file when it does not exist", async () => {
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = await readSettings();
    expect(JSON.stringify(doc["providers"])).toContain(SAMPLE_BACKEND.baseUrl);
    expect(doc["model"]).toEqual({ name: `switchboard_prof-qwen-1/${SAMPLE_BACKEND.modelName}` });
  });

  it("backs up an existing settings file once, before the first change", async () => {
    const original = JSON.stringify(EXISTING_SETTINGS, null, 2);
    await seedSettings(original);
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, true);

    const backups = (await readdir(qwenDir())).filter((name) => name.endsWith(".bak"));
    expect(backups).toEqual(["settings.json.switchboard.bak"]);
    expect(await readFile(join(qwenDir(), backups[0] ?? ""), "utf8")).toBe(original);
  });

  it("keeps the keys it does not own and captures the official model and sign-in type", async () => {
    await seedSettings(JSON.stringify(EXISTING_SETTINGS));
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    const captured = await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = await readSettings();
    expect(captured).toEqual({ qwenModel: "official-model", qwenAuthType: "qwen-oauth" });
    expect(doc["theme"]).toBe("dark");
    expect(doc["mcpServers"]).toEqual(EXISTING_SETTINGS.mcpServers);
    expect(doc["security"]).toEqual(EXISTING_SETTINGS.security);
    expect(doc["model"]).toMatchObject({ extra: 1 });
  });

  it("captures nothing when the tool is already on a custom provider", async () => {
    await seedSettings(JSON.stringify(EXISTING_SETTINGS));
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    expect(await adapter.applyCustomProvider(SAMPLE_BACKEND, true)).toEqual({});
  });

  it("writes two-space JSON with Unix line endings, whatever the file used before", async () => {
    await seedSettings(JSON.stringify(EXISTING_SETTINGS, null, 4).replaceAll("\n", "\r\n"));
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(settingsPath(), "utf8");
    expect(text).not.toContain("\r");
    expect(text).toContain('\n  "theme": "dark"');
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("reads a settings file that starts with a byte-order mark", async () => {
    await seedSettings(`${BYTE_ORDER_MARK}${JSON.stringify(EXISTING_SETTINGS)}`);
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(settingsPath(), "utf8");
    expect(text.startsWith(BYTE_ORDER_MARK)).toBe(false);
    expect((JSON.parse(text) as Record<string, unknown>)["theme"]).toBe("dark");
  });

  it("restores the official account settings and keeps the rest of the file", async () => {
    await seedSettings(JSON.stringify(EXISTING_SETTINGS));
    const adapter = new QwenAdapter(home, NO_COMMANDS);
    const captured = await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    await adapter.applyOfficialAccount(captured);

    const doc = await readSettings();
    expect(doc).toEqual(EXISTING_SETTINGS);
  });

  it("reports the tool's state: version, sign-in and a provider it did not choose", async () => {
    await seedSettings(JSON.stringify({ providers: { switchboard_old: {} } }));
    await writeFile(join(qwenDir(), "qoder_oauth_creds.json"), "{}", "utf8");
    const adapter = new QwenAdapter(home, commandRunner({ "--version": { stdout: "0.4.0\n" } }));

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: true,
      version: "0.4.0",
      configPath: settingsPath(),
      configExists: true,
      detectedExternalOverride: "settings.json has Switchboard provider (switchboard_old)",
    });
    expect(environment.auth).toMatchObject({ loggedIn: true, planLabel: "OAuth stored" });
  });

  it("reports a tool that is not installed and not signed in", async () => {
    const adapter = new QwenAdapter(home, NO_COMMANDS);

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: false,
      configExists: false,
      detectedExternalOverride: null,
    });
    expect(environment.auth.loggedIn).toBe(false);
  });

  it("opens the official sign-in through the command runner", async () => {
    const adapter = new QwenAdapter(home, commandRunner({}));

    expect(await adapter.launchOfficialAuth()).toMatchObject({ command: "qwen", launched: true });
  });
});
