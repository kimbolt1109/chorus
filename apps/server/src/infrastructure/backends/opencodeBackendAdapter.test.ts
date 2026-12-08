import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Backend } from "@/domain/backends/backendModel.js";
import type { CommandResult, CommandRunner } from "@/domain/backends/backendPorts.js";

import { OpenCodeAdapter } from "./opencodeBackendAdapter.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const SAMPLE_BACKEND: Backend = {
  id: "prof-opencode-1",
  cliId: "opencode",
  name: "OpenCode Proxy",
  baseUrl: "https://opencode.example.test/v1",
  modelName: "example-oc-model",
  authToken: "made-up-opencode-token",
  maxContextLength: 64000,
  openCodeProtocol: "openai-compatible",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

const EXISTING_CONFIG = `{
  // my theme
  "theme": "dark", /* inline note */
  "model": "official/official-model",
  "keybinds": { "leader": "ctrl+x", },
}
`;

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
  home = await mkdtemp(join(tmpdir(), "chorus-opencode-adapter-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function openCodeDir(): string {
  return join(home, ".config", "opencode");
}

function jsoncPath(): string {
  return join(openCodeDir(), "opencode.jsonc");
}

async function seed(fileName: string, content: string): Promise<void> {
  await mkdir(openCodeDir(), { recursive: true });
  await writeFile(join(openCodeDir(), fileName), content, "utf8");
}

async function readParsed(filePath: string): Promise<Record<string, unknown>> {
  return parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
}

describe("OpenCodeAdapter", () => {
  it("creates the config file when it does not exist", async () => {
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = await readParsed(jsoncPath());
    expect(doc["$schema"]).toBe("https://opencode.ai/config.json");
    expect(JSON.stringify(doc["providers"])).toContain(SAMPLE_BACKEND.baseUrl);
    expect(String(doc["model"])).toMatch(/\/example-oc-model$/);
  });

  it("backs up an existing config once, before the first change", async () => {
    await seed("opencode.jsonc", EXISTING_CONFIG);
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, true);

    const backups = (await readdir(openCodeDir())).filter((name) => name.endsWith(".bak"));
    expect(backups).toEqual(["opencode.jsonc.switchboard.bak"]);
    expect(await readFile(join(openCodeDir(), backups[0] ?? ""), "utf8")).toBe(EXISTING_CONFIG);
  });

  it("keeps the keys and the comments it does not own", async () => {
    await seed("opencode.jsonc", EXISTING_CONFIG);
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    const captured = await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(jsoncPath(), "utf8");
    const doc = await readParsed(jsoncPath());
    expect(captured).toEqual({ openCodeModel: "official/official-model" });
    expect(text).toContain("// my theme");
    expect(text).toContain("/* inline note */");
    expect(doc["theme"]).toBe("dark");
    expect(doc["keybinds"]).toEqual({ leader: "ctrl+x" });
  });

  it("captures nothing when the tool is already on a custom provider", async () => {
    await seed("opencode.jsonc", EXISTING_CONFIG);
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    expect(await adapter.applyCustomProvider(SAMPLE_BACKEND, true)).toEqual({});
  });

  it("edits opencode.json in place when that is the file the tool has", async () => {
    await seed("opencode.json", '{ "theme": "dark" }\n');
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const doc = await readParsed(join(openCodeDir(), "opencode.json"));
    expect(doc["theme"]).toBe("dark");
    expect(JSON.stringify(doc["providers"])).toContain(SAMPLE_BACKEND.baseUrl);
    expect(await readdir(openCodeDir())).not.toContain("opencode.jsonc");
  });

  it("reads a config that starts with a byte-order mark", async () => {
    await seed("opencode.jsonc", `${BYTE_ORDER_MARK}${EXISTING_CONFIG}`);
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    const text = await readFile(jsoncPath(), "utf8");
    expect(text.startsWith(BYTE_ORDER_MARK)).toBe(false);
    expect(text).toContain("// my theme");
    expect((await readParsed(jsoncPath()))["theme"]).toBe("dark");
  });

  it("restores the official account settings and keeps the rest of the file", async () => {
    await seed("opencode.jsonc", EXISTING_CONFIG);
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);
    await adapter.applyCustomProvider(SAMPLE_BACKEND, false);

    await adapter.applyOfficialAccount({ openCodeModel: "official/official-model" });

    const text = await readFile(jsoncPath(), "utf8");
    const doc = await readParsed(jsoncPath());
    expect(text).not.toContain(SAMPLE_BACKEND.baseUrl);
    expect(doc["model"]).toBe("official/official-model");
    expect(doc["theme"]).toBe("dark");
    expect(text).toContain("// my theme");
  });

  it("reports the tool's state: version, sign-in and a provider it did not choose", async () => {
    await seed("opencode.jsonc", '{ "providers": { "switchboard_old": {} } }\n');
    const adapter = new OpenCodeAdapter(
      home,
      commandRunner({
        "--version": { stdout: "1.2.3\n" },
        "auth list": { stdout: "opencode  stored\nanthropic  environment\n" },
      }),
    );

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: true,
      version: "1.2.3",
      configPath: jsoncPath(),
      configExists: true,
      detectedExternalOverride: "opencode.jsonc has Switchboard provider (switchboard_old)",
    });
    expect(environment.auth).toMatchObject({ loggedIn: true, accountLabel: "OpenCode Personal" });
  });

  it("reports a tool that is not installed and not signed in", async () => {
    const adapter = new OpenCodeAdapter(home, NO_COMMANDS);

    const environment = await adapter.inspectEnvironment();

    expect(environment).toMatchObject({
      installed: false,
      configPath: jsoncPath(),
      configExists: false,
      detectedExternalOverride: null,
    });
    expect(environment.auth.loggedIn).toBe(false);
  });

  it("opens the official sign-in through the command runner", async () => {
    const adapter = new OpenCodeAdapter(home, commandRunner({}));

    expect(await adapter.launchOfficialAuth()).toMatchObject({
      command: "opencode auth login",
      launched: true,
    });
  });
});
