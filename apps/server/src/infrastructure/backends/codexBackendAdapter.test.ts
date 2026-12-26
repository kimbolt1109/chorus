import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Backend } from "@/domain/backends/backendModel.js";
import type { CommandResult, CommandRunner } from "@/domain/backends/backendPorts.js";

import { CodexAdapter } from "./codexBackendAdapter.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const SAMPLE_BACKEND: Backend = {
  id: "prof-codex-1",
  cliId: "codex",
  name: "Codex Proxy",
  baseUrl: "https://codex.example.test/v1",
  modelName: "example-codex-model",
  authToken: "made-up-codex-token",
  maxContextLength: 128000,
  codexWireApi: "chat",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

const EXISTING_CONFIG = [
  "# my codex settings",
  'approval_policy = "never"',
  'model = "official-model"',
  "",
  "# keep this note",
  "[mcp_servers.docs]",
  'command = "docs-server"',
  "",
].join("\n");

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
  home = await mkdtemp(join(tmpdir(), "chorus-codex-adapter-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function codexDir(): string {
  return join(home, ".codex");
}

function configPath(): string {
  return join(codexDir(), "config.toml");
}

async function seedConfig(content: string): Promise<void> {
  await mkdir(codexDir(), { recursive: true });
  await writeFile(configPath(), content, "utf8");
}

describe("CodexAdapter", () => {
  it("creates the config file when it does not exist", async () => {
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(configPath(), "utf8");
    expect(text).toContain(`model = "${SAMPLE_BACKEND.modelName}"`);
    expect(text).toContain(`base_url = "${SAMPLE_BACKEND.baseUrl}"`);
    expect(text).toContain('wire_api = "chat"');
    expect(text).toContain("model_context_window = 128000");
  });

  it("backs up an existing config once, before the first change", async () => {
    await seedConfig(EXISTING_CONFIG);
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, true);

    const backups = (await readdir(codexDir())).filter((name) => name.endsWith(".bak"));
    expect(backups).toEqual(["config.toml.switchboard.bak"]);
    expect(await readFile(join(codexDir(), backups[0] ?? ""), "utf8")).toBe(EXISTING_CONFIG);
  });

  it("keeps the keys, sections and comments it does not own", async () => {
    await seedConfig(EXISTING_CONFIG);
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    const captured = await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(configPath(), "utf8");
    expect(captured).toEqual({
      codexModel: "official-model",
      codexLines: { model: 'model = "official-model"' },
    });
    expect(text).toContain("# my codex settings");
    expect(text).toContain("# keep this note");
    expect(text).toContain('approval_policy = "never"');
    expect(text).toContain("[mcp_servers.docs]");
    expect(text).toContain('command = "docs-server"');
    expect(text).not.toContain('"official-model"');
  });

  it("captures nothing when the tool is already on a custom provider", async () => {
    await seedConfig(EXISTING_CONFIG);
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    expect(await adapter.applyCustomProvider(SAMPLE_BACKEND, true)).toEqual({});
  });

  it("keeps every key when the file uses Windows line endings", async () => {
    await seedConfig(EXISTING_CONFIG.replaceAll("\n", "\r\n"));
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(configPath(), "utf8");
    expect(text).toContain("# my codex settings");
    expect(text).toContain('approval_policy = "never"');
    expect(text).toContain('command = "docs-server"');
  });

  it("reads a config that starts with a byte-order mark", async () => {
    await seedConfig(`${BYTE_ORDER_MARK}${EXISTING_CONFIG}`);
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    const captured = await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(configPath(), "utf8");
    expect(text.startsWith(BYTE_ORDER_MARK)).toBe(false);
    expect(text.startsWith("# my codex settings")).toBe(true);
    expect(captured).toEqual({
      codexModel: "official-model",
      codexLines: { model: 'model = "official-model"' },
    });
  });

  it("restores the official account settings and keeps the rest of the file", async () => {
    await seedConfig(EXISTING_CONFIG);
    const adapter = new CodexAdapter(home, NO_COMMANDS);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    await adapter.applyOfficialAccount({ codexModel: "official-model" });

    const text = await readFile(configPath(), "utf8");
    expect(text).not.toContain(SAMPLE_BACKEND.baseUrl);
    expect(text).not.toContain("model_provider");
    expect(text).not.toContain("model_context_window");
    expect(text).toContain('model = "official-model"');
    expect(text).toContain("# my codex settings");
    expect(text).toContain("[mcp_servers.docs]");
  });

  it("reports the tool's state: version, sign-in and a provider it did not choose", async () => {
    await seedConfig('model_provider = "someone_else"\n');
    await mkdir(codexDir(), { recursive: true });
    await writeFile(
      join(codexDir(), "auth.json"),
      JSON.stringify({ auth_mode: "chatgpt" }),
      "utf8",
    );
    const adapter = new CodexAdapter(
      home,
      commandRunner({
        "--version": { stdout: "codex-cli 9.9.9\n" },
        "login status": { stdout: "Logged in using ChatGPT\n" },
      }),
    );

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: true,
      version: "codex-cli 9.9.9",
      configPath: configPath(),
      configExists: true,
      detectedExternalOverride: 'config.toml sets model_provider = "someone_else"',
    });
    expect(environment.auth).toMatchObject({ loggedIn: true, accountLabel: "ChatGPT Account" });
  });

  it("reports a tool that is not installed and not signed in", async () => {
    const adapter = new CodexAdapter(home, NO_COMMANDS);

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: false,
      version: null,
      configExists: false,
      detectedExternalOverride: null,
    });
    expect(environment.auth.loggedIn).toBe(false);
  });

  it("opens the official sign-in through the command runner", async () => {
    const adapter = new CodexAdapter(home, commandRunner({}));

    expect(await adapter.launchOfficialAuth()).toMatchObject({
      command: "codex login",
      launched: true,
    });
  });
});
