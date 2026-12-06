import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PermissionMode, ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  agyFlavor,
  normalizeAgyToolCall,
  parseAgyModels,
} from "@/infrastructure/providers/acp/agyFlavor.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

const PROFILE: ProviderProfile = {
  id: "agy-main",
  kind: "acp",
  label: "Antigravity",
  binaryPath: null,
  enabled: true,
  flavor: "agy",
  lean: false,
  maxConcurrentSessions: 2,
};

const AGENT: AgentFacts = {
  name: "Antigravity ACP Server",
  version: "1.5.25",
  canResume: true,
  canLoad: true,
  canFork: true,
  acceptsImages: true,
  advertisesHttpMcp: false,
  advertisesSystemPromptAppend: true,
};

function depsWithEnv(env: Record<string, string | undefined>): AdapterDeps {
  return depsStub({ env });
}

describe("agy capabilities", () => {
  it("only offers the modes a toolPermission profile enforces and no plan mode", () => {
    expect(agyFlavor.capabilities()).toMatchObject({
      permissionModes: ["ask", "edits", "auto", "full"],
      supportsSteer: false,
      supportsModeSwitch: false,
      supportsQuestions: false,
      hasBackgroundWork: false,
      reportsQuota: true,
    });
  });

  it("drops what the connected agent does not offer", () => {
    const bare = agyFlavor.sessionCapabilities(
      {
        ...AGENT,
        canResume: false,
        canLoad: false,
        canFork: false,
        acceptsImages: false,
        advertisesSystemPromptAppend: false,
      },
      { model: null, effort: null, mode: null },
    );
    expect(bare).toMatchObject({
      supportsResume: false,
      supportsFork: false,
      supportsImages: false,
      supportsSystemPromptAppend: false,
    });
    expect(
      agyFlavor.sessionCapabilities(AGENT, { model: null, effort: null, mode: null }),
    ).toMatchObject({ supportsResume: true, supportsFork: true, supportsSystemPromptAppend: true });
  });
});

describe("agy mode mapping", () => {
  it.each<[PermissionMode, string, string[]]>([
    ["ask", "strict", ["default"]],
    ["edits", "request-review", ["default"]],
    ["auto", "request-review", ["auto", "default"]],
    ["full", "always-proceed", ["default"]],
  ])("maps %s to the %s profile and session modes %j", (mode, level, sessionModes) => {
    expect(agyFlavor.mapMode(mode)).toEqual({ level, sessionModes });
  });

  it("does not map plan, which agy does not enforce as read-only", () => {
    expect(agyFlavor.mapMode("plan")).toBeNull();
  });
});

describe("agy system prompt", () => {
  it("passes the append under _meta.antigravity only when the agent advertised it", () => {
    expect(agyFlavor.systemPromptMeta("Be brief.", AGENT)).toEqual({
      antigravity: { systemPrompt: { append: "Be brief." } },
    });
    expect(
      agyFlavor.systemPromptMeta("Be brief.", { ...AGENT, advertisesSystemPromptAppend: false }),
    ).toBeUndefined();
  });
});

describe("parseAgyModels", () => {
  it("groups ids with the effort baked in into one entry per family", () => {
    const models = parseAgyModels([
      "claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
      "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
      "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
      "gemini-pro-orchestrator\tOrchestrator (Carbon)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    ]);
    expect(models).toEqual([
      {
        id: "claude-sonnet-5-5",
        label: "Claude Sonnet 5.5",
        efforts: ["low", "medium", "high"],
        defaultEffort: "high",
        quotaPool: "3p",
      },
      {
        id: "gemini-pro-orchestrator",
        label: "Orchestrator (Carbon)",
        efforts: [],
        quotaPool: "gemini",
      },
      { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["xhigh"], quotaPool: "gemini" },
    ]);
  });

  it("skips blank lines and uses the id as the label when the name is missing", () => {
    expect(parseAgyModels(["", "  ", "model-x"])).toEqual([
      { id: "model-x", label: "model-x", efforts: [], quotaPool: null },
    ]);
  });
});

describe("normalizeAgyToolCall", () => {
  it("reads the shell command from CommandLine and hides toolSummary", () => {
    const facts = normalizeAgyToolCall({
      toolCallId: "t1",
      name: "run_command",
      kind: "execute",
      rawInput: { CommandLine: "node --version", toolSummary: "Node check", WaitMs: 5 },
      rawOutput: { output: "v24", exit_code: 3 },
    });
    expect(facts).toMatchObject({
      toolName: "run_command",
      command: "node --version",
      exitCode: 3,
      isMcp: false,
      input: { CommandLine: "node --version", WaitMs: 5 },
    });
  });

  it("collects file paths from agy's argument names", () => {
    const facts = normalizeAgyToolCall({
      toolCallId: "t1",
      name: "write_file",
      kind: "edit",
      rawInput: { Path: "C:\\lab\\a.txt", Content: "hi" },
    });
    expect(facts.paths).toEqual(["C:\\lab\\a.txt"]);
  });

  it.each([
    ["MCP Tool report_result", {}, "report_result"],
    ["Run mcp_chorus_report?", {}, "mcp_chorus_report"],
    ["call_mcp_tool", { ServerName: "chorus", ToolName: "report" }, "chorus.report"],
  ])("recognises an MCP tool call by %s", (title, rawInput, toolName) => {
    const facts = normalizeAgyToolCall({ toolCallId: "t1", title, rawInput });
    expect(facts).toMatchObject({ isMcp: true, toolName });
  });

  it("does not call a plain file call an MCP tool", () => {
    expect(normalizeAgyToolCall({ toolCallId: "t1", title: "File hello.txt" }).isMcp).toBe(false);
  });
});

describe("agy findBinary", () => {
  let root: string;

  function makeAgy(directory: string): string {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "agy.exe"), "");
    writeFileSync(join(directory, "agy"), "");
    return directory;
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chorus-agy-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("uses the profile's own path whatever it is", () => {
    const profile = { ...PROFILE, binaryPath: "C:\\tools\\agy.EXE" };
    expect(agyFlavor.findBinary(profile, depsWithEnv({}))).toBe("C:\\tools\\agy.EXE");
  });

  it("finds agy on PATH", () => {
    const bin = makeAgy(join(root, "bin"));
    const found = agyFlavor.findBinary(PROFILE, depsWithEnv({ PATH: bin }));
    expect(found).not.toBeNull();
    expect(found?.startsWith(bin)).toBe(true);
  });

  it("falls back to the per-user install folder under LOCALAPPDATA", () => {
    const bin = makeAgy(join(root, "agy", "bin"));
    const found = agyFlavor.findBinary(PROFILE, depsWithEnv({ PATH: "", LOCALAPPDATA: root }));
    expect(found?.startsWith(bin)).toBe(true);
  });

  it("reports null when agy is nowhere", () => {
    expect(agyFlavor.findBinary(PROFILE, depsWithEnv({ PATH: "", LOCALAPPDATA: root }))).toBeNull();
    expect(agyFlavor.findBinary(PROFILE, depsWithEnv({ PATH: "" }))).toBeNull();
  });
});
