import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { nodeScript } from "@tests/support/nodeScript.js";

import { agyProfile, createHarness, type Harness } from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const RESEARCH = new URL("../../../../../../docs/research/fixtures/agy/", import.meta.url);
const MODELS = new URL("models.txt", RESEARCH);
const USAGE = new URL("usage.json", RESEARCH);

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

function printFile(url: URL): string {
  const path = JSON.stringify(fileURLToPath(url));
  return `process.stdout.write(require("node:fs").readFileSync(${path}, "utf8"))`;
}

/** An agy whose subcommands answer from scripts; the adapter's real spawn arguments are kept. */
function scriptedAgy(answers: Record<string, string>): Harness {
  const harness = createHarness({ transcripts: [], spawns: [] });
  harnesses.push(harness);
  harness.deps.spawn = (spec) => {
    harness.spawned.push(spec);
    const source = answers[spec.args.join(" ")];
    if (source === undefined) throw new Error(`unexpected agy command: ${spec.args.join(" ")}`);
    const proc = spawnCli({ ...nodeScript(source), cwd: harness.workDir, env: {} });
    harness.processes.push(proc);
    return proc;
  };
  return harness;
}

const installed = { binaryPath: process.execPath };
/** Long enough for a healthy scripted command to start Node and answer on a busy machine. */
const HANG_TIMEOUT_MS = 4000;

describe("probe", () => {
  it("reads the agy version and groups the baked-in effort ids into model families", async () => {
    const harness = scriptedAgy({
      "--version": `console.log("agy 1.5.25")`,
      models: printFile(MODELS),
    });
    const status = await createAcpAdapter(agyProfile(installed), harness.deps).probe();

    expect(status).toMatchObject({
      profileId: "agy-main",
      installed: true,
      version: "1.5.25",
      signedIn: "unknown",
      binaryPath: process.execPath,
      warnings: [],
      checkedAt: "2026-12-05T20:00:00.000Z",
    });
    expect(status.models.map((model) => model.id)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "gemini-pro-orchestrator-argon",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(status.models.find((model) => model.id === "claude-sonnet-5-5")).toEqual({
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      quotaPool: "3p",
    });
    expect(status.models.find((model) => model.id === "gemini-4-neon")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    const commands = harness.spawned.map((spec) => spec.args).sort();
    expect(commands).toEqual([["--version"], ["models"]]);
    for (const spec of harness.spawned) {
      expect(spec.command).toBe(process.execPath);
      expect(spec.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
      expect(spec.cwd).toBe(harness.dataDir);
    }
  });

  it("reports installed:false instead of throwing when agy is missing", async () => {
    const harness = scriptedAgy({});
    const adapter = createAcpAdapter(agyProfile({ binaryPath: null }), {
      ...harness.deps,
      env: { PATH: "" },
    });
    const status = await adapter.probe();
    expect(status).toMatchObject({ installed: false, version: null, binaryPath: null, models: [] });
    expect(status.warnings[0]).toContain("executable was not found");
    expect(harness.spawned).toHaveLength(0);
  });

  it("warns about an agy older than the quota command", async () => {
    const harness = scriptedAgy({
      "--version": `console.log("agy 1.5.20")`,
      models: printFile(MODELS),
    });
    const status = await createAcpAdapter(agyProfile(installed), harness.deps).probe();
    expect(status.version).toBe("1.5.20");
    expect(status.warnings).toEqual([expect.stringContaining("1.5.22 or newer")]);
  });

  it("kills a command that hangs and says so", async () => {
    const harness = scriptedAgy({
      "--version": `setInterval(() => {}, 1000)`,
      models: printFile(MODELS),
    });
    const adapter = createAcpAdapter(agyProfile(installed), harness.deps, {
      timeouts: { requestMs: HANG_TIMEOUT_MS },
    });
    const status = await adapter.probe();
    expect(status.version).toBeNull();
    expect(status.models.length).toBeGreaterThan(0);
    expect(status.warnings).toEqual([
      expect.stringContaining(`did not finish within ${HANG_TIMEOUT_MS} ms`),
    ]);
    const hung = harness.processes.find(
      (_, index) => harness.spawned[index]?.args[0] === "--version",
    );
    expect((await hung?.exited)?.code ?? "killed").not.toBe(0);
  });

  it("reads only the version for a generic ACP profile and lists no models", async () => {
    const harness = scriptedAgy({ "--version": `console.log("acp-agent 0.9.1")` });
    const profile = agyProfile({ flavor: undefined, ...installed });
    const status = await createAcpAdapter(profile, harness.deps).probe();
    expect(status).toMatchObject({
      installed: true,
      version: "0.9.1",
      models: [],
      warnings: [],
      binaryPath: process.execPath,
    });
    expect(harness.spawned.map((spec) => spec.args)).toEqual([["--version"]]);
  });

  it("reports a generic agent whose --version fails without throwing", async () => {
    const harness = scriptedAgy({ "--version": `console.error("no such flag"); process.exit(2)` });
    const profile = agyProfile({ flavor: undefined, ...installed });
    const status = await createAcpAdapter(profile, harness.deps).probe();
    expect(status).toMatchObject({ installed: true, version: null, models: [] });
    expect(status.warnings).toEqual([expect.stringContaining("--version failed (exit 2)")]);
  });

  it("reads the OpenCode model catalog without opening an ACP session", async () => {
    const harness = scriptedAgy({
      "--version": `console.log("2.4.5")`,
      "models --standalone": `
        console.log("Loading model catalog");
        console.log("opencode/deepseek-v4.1-flash-free");
        console.log("opencode/deepseek-v4.1-flash-free");
        console.log("openrouter/anthropic/claude-sonnet");
      `,
      "auth list --standalone": `console.log("OpenRouter  API key  stored")`,
    });
    const profile = agyProfile({ flavor: "opencode", ...installed });
    const status = await createAcpAdapter(profile, harness.deps).probe();
    expect(status).toMatchObject({
      installed: true,
      version: "2.4.5",
      signedIn: "yes",
      warnings: [],
    });
    expect(status.models.map(({ id, group }) => [id, group])).toEqual([
      ["openrouter/anthropic/claude-sonnet", "openrouter"],
      ["opencode/deepseek-v4.1-flash-free", "opencode"],
    ]);
    expect(status.groups).toEqual([
      { id: "openrouter", label: "OpenRouter", connected: true },
      { id: "opencode", label: "Opencode", connected: false },
    ]);
    expect(harness.spawned.map((spec) => spec.args)).toEqual([
      ["--version"],
      ["models", "--standalone"],
      ["auth", "list", "--standalone"],
    ]);
  });

  it("leaves OpenCode sign-in unknown, with a warning, when its credential list fails", async () => {
    const harness = scriptedAgy({
      "--version": `console.log("2.4.6")`,
      "models --standalone": `console.log("opencode-go/muse-ember-1.1-free")`,
      "auth list --standalone": `console.error("service unavailable"); process.exit(3)`,
    });
    const profile = agyProfile({ flavor: "opencode", ...installed });
    const status = await createAcpAdapter(profile, harness.deps).probe();
    expect(status).toMatchObject({ installed: true, version: "2.4.6", signedIn: "unknown" });
    expect(status.groups).toBeUndefined();
    expect(status.models.map(({ id }) => id)).toEqual(["opencode-go/muse-ember-1.1-free"]);
    expect(status.warnings).toEqual([
      expect.stringContaining("opencode auth list failed (exit 3)"),
    ]);
  });

  it("retains the OpenCode version when the installed CLI cannot list models", async () => {
    const harness = scriptedAgy({
      "--version": `console.log("2.4.5")`,
      "models --standalone": `console.error("Unknown option --standalone"); process.exit(2)`,
      "auth list --standalone": `console.log("OpenCode  Personal  stored")`,
    });
    const profile = agyProfile({ flavor: "opencode", ...installed });
    const status = await createAcpAdapter(profile, harness.deps).probe();
    expect(status).toMatchObject({ installed: true, version: "2.4.5", models: [] });
    expect(status.warnings).toEqual([expect.stringContaining("opencode models failed (exit 2)")]);
  });
});

describe("readQuota", () => {
  it("maps `agy usage --json` to one window per enabled bucket", async () => {
    const harness = scriptedAgy({ "usage --json": printFile(USAGE) });
    const snapshot = await createAcpAdapter(agyProfile(installed), harness.deps).readQuota();

    expect(snapshot).toEqual({
      profileId: "agy-main",
      source: "cli-call",
      readAt: "2026-12-05T20:00:00.000Z",
      windows: [
        {
          id: "gemini-weekly",
          label: "Gemini Models weekly limit",
          usedPercent: 100,
          resetsAt: "2026-12-08T12:42:46.000Z",
          pool: "gemini",
          minutes: 10_080,
        },
        {
          id: "3p-weekly",
          label: "Claude and GPT models weekly limit",
          usedPercent: 50,
          resetsAt: "2026-12-10T13:42:53.000Z",
          pool: "3p",
          minutes: 10_080,
        },
        {
          id: "3p-5h",
          label: "Claude and GPT models 5-hour limit",
          usedPercent: 0,
          resetsAt: null,
          pool: "3p",
          minutes: 300,
        },
      ],
    });
    expect(harness.spawned[0]?.args).toEqual(["usage", "--json"]);
    expect(harness.spawned[0]?.removeEnv).toBeUndefined();
    expect(harness.spawned[0]?.cwd).toBe(harness.dataDir);
  });

  it("returns null and logs a warning with redacted stderr when agy usage exits non-zero", async () => {
    const harness = scriptedAgy({
      "usage --json": `console.error("usage: unknown command token=abc123secret"); process.exit(2)`,
    });
    const snapshot = await createAcpAdapter(agyProfile(installed), harness.deps).readQuota();
    expect(snapshot).toBeNull();
    const warnings = harness.logs.filter((entry) => entry.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("exit 2");
    expect(warnings[0]?.fields?.stderr).toContain("token=[redacted]");
    expect(JSON.stringify(warnings)).not.toContain("abc123secret");
  });

  it("returns null and logs a warning when agy usage hangs", async () => {
    const harness = scriptedAgy({ "usage --json": `setInterval(() => {}, 1000)` });
    const adapter = createAcpAdapter(agyProfile(installed), harness.deps, {
      timeouts: { requestMs: 300 },
    });
    const snapshot = await adapter.readQuota();
    expect(snapshot).toBeNull();
    const warnings = harness.logs.filter((entry) => entry.level === "warn");
    expect(warnings.some((entry) => entry.message.includes("did not finish within 300 ms"))).toBe(
      true,
    );
  });

  it("returns null and logs a warning with redacted stderr when agy usage prints an unexpected shape", async () => {
    const harness = scriptedAgy({
      "usage --json": `console.error("debug password=hunter2"); console.log("not json")`,
    });
    const snapshot = await createAcpAdapter(agyProfile(installed), harness.deps).readQuota();
    expect(snapshot).toBeNull();
    const warnings = harness.logs.filter((entry) => entry.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("unexpected shape");
    expect(warnings[0]?.fields?.stderr).toContain("password=[redacted]");
    expect(JSON.stringify(warnings)).not.toContain("hunter2");
  });

  it("returns null instead of failing when the configured executable does not exist", async () => {
    const harness = scriptedAgy({});
    const adapter = createAcpAdapter(
      agyProfile({ binaryPath: "C:\\no\\such\\dir\\agy.EXE" }),
      harness.deps,
    );
    expect(await adapter.readQuota()).toBeNull();
    expect(harness.spawned).toHaveLength(0);
  });

  it("returns null when agy is not installed", async () => {
    const harness = scriptedAgy({});
    const adapter = createAcpAdapter(agyProfile({ binaryPath: null }), {
      ...harness.deps,
      env: { PATH: "" },
    });
    expect(await adapter.readQuota()).toBeNull();
  });
});
