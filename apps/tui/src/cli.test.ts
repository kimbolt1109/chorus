import {
  renderDotSpriteBraille,
  renderDotSpriteInline,
  type OpenAiChatResponse,
  type ShellSnapshot,
} from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { stripAnsi } from "@/ui/ansi.js";

import { CliUsageError, formatUsageGuide, parseCliArgs, runCli } from "./cli.js";

function baseConfig(): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:4317",
    sessionToken: "tok",
    noColor: true,
    env: { PATH: "/usr/bin" },
  };
}

function captureStream() {
  let out = "";
  return {
    stream: {
      write(chunk: string | Uint8Array): boolean {
        out += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    read: () => out,
  };
}

describe("parseCliArgs", () => {
  it("parses default tui, tui subcommand, status, and --help", () => {
    expect(parseCliArgs([])).toEqual({ kind: "tui" });
    expect(parseCliArgs(["tui"])).toEqual({ kind: "tui" });
    expect(parseCliArgs(["status", "--url", "http://127.0.0.1:3001/"])).toEqual({
      kind: "status",
      serverUrlOverride: "http://127.0.0.1:3001",
    });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
  });

  it("parses fugu and council prompts with --format and --group", () => {
    expect(parseCliArgs(["fugu", "Compare", "SQLite", "modes"])).toEqual({
      kind: "council",
      format: "fugu",
      prompt: "Compare SQLite modes",
    });
    expect(
      parseCliArgs([
        "council",
        "--format",
        "debate",
        "--group",
        "fast-team",
        "Should we split the package?",
      ]),
    ).toEqual({
      kind: "council",
      format: "debate",
      groupId: "fast-team",
      prompt: "Should we split the package?",
    });
  });

  it("parses attach targets and rejects unknown targets or formats", () => {
    expect(parseCliArgs(["attach", "opencode", "--", "--model", "qwen3"])).toEqual({
      kind: "attach",
      target: "opencode",
      args: ["--model", "qwen3"],
    });
    expect(() => parseCliArgs(["attach", "vim"])).toThrow(CliUsageError);
    expect(() => parseCliArgs(["council", "--format", "bogus", "hi"])).toThrow(CliUsageError);
    expect(() => parseCliArgs(["fugu"])).toThrow(CliUsageError);
    expect(() => parseCliArgs(["unknown-cmd"])).toThrow(CliUsageError);
  });
});

describe("runCli", () => {
  it("prints usage guide on --help", async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const code = await runCli(["--help"], baseConfig(), {
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(code).toBe(0);
    expect(stdout.read()).toBe(`${formatUsageGuide()}\n`);
    expect(stderr.read()).toBe("");
  });

  it("prints Uriel Braille banner, health, and connected providers for uriel status", async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const shellSnap: ShellSnapshot = {
      projects: [],
      threads: [],
      teamRuns: [],
      providers: [
        {
          profile: {
            id: "claude",
            kind: "claude",
            label: "Claude Code",
            binaryPath: null,
            enabled: true,
            lean: false,
            maxConcurrentSessions: 2,
          },
          capabilities: {
            permissionModes: ["ask", "plan", "auto"],
            supportsInterrupt: true,
            supportsResume: true,
            supportsFork: true,
            supportsSteer: true,
            supportsModelSwitch: true,
            supportsModeSwitch: true,
            supportsApprovals: true,
            supportsQuestions: true,
            supportsSystemPromptAppend: true,
            supportsMcpInjection: true,
            supportsImages: true,
            streamsCommandOutput: true,
            hasBackgroundWork: true,
            reportsQuota: true,
          },
          status: {
            profileId: "claude",
            installed: true,
            version: "2.1.0",
            signedIn: "yes",
            binaryPath: "/usr/bin/claude",
            models: [],
            warnings: [],
            checkedAt: "2026-12-09T00:00:00.000Z",
          },
          quota: null,
        },
      ],
    };

    const client: UrielClient = {
      state: "disconnected",
      onStateChange: () => () => {},
      connect: vi.fn(async () => {}),
      close: vi.fn(),
      request: vi.fn() as UrielClient["request"],
      subscribe: vi.fn((_topic, handlers) => {
        handlers.onSnapshot(shellSnap, 1);
        return () => {};
      }),
      health: vi.fn(async () => ({ ok: true, protocol: 1 })),
      listOpenAiModels: vi.fn(async () => [
        {
          id: "uriel/fugu",
          object: "model" as const,
          created: 1700000000,
          owned_by: "uriel" as const,
          description: "Fugu synthesis",
        },
      ]),
      runFuguCompletion: vi.fn(),
    };

    const code = await runCli(["status"], baseConfig(), {
      createClient: () => client,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(code).toBe(0);
    const out = stripAnsi(stdout.read());
    const [top, bottom] = renderDotSpriteBraille("uriel", "done");
    expect(out).toContain(top);
    expect(out).toContain(bottom);
    expect(out).toContain("healthy (protocol v1)");
    expect(out).toContain(renderDotSpriteInline("claude"));
    expect(out).toContain("Claude Code");
    expect(out).toContain("uriel/fugu");
  });

  it("invokes /v1/chat/completions and prints formatted decision + agreement/dissent for fugu/council", async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const response: OpenAiChatResponse = {
      id: "chatcmpl-2",
      object: "chat.completion",
      created: 1700000000,
      model: "uriel/council",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              '```uriel-decision\n{"recommendation":"Use Node 24 built-ins","reasons":["Zero deps"],"agreement":"majority","dissent":[{"label":"B","point":"Check older runtimes"}],"confidence":"high","openQuestions":[],"nextSteps":[]}\n```',
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      uriel_meta: {
        councilId: "c-2",
        format: "council",
        agreement: "majority",
        confidence: "high",
        voicesParticipated: 3,
        verificationPassed: true,
      },
    };
    const runFuguCompletion = vi.fn(async () => response);
    const client: UrielClient = {
      state: "disconnected",
      onStateChange: () => () => {},
      connect: vi.fn(async () => {}),
      close: vi.fn(),
      request: vi.fn() as UrielClient["request"],
      subscribe: vi.fn(() => () => {}),
      health: vi.fn(),
      listOpenAiModels: vi.fn(),
      runFuguCompletion,
    };

    const code = await runCli(
      ["council", "--format", "council", "--group", "g-1", "Pick runtime"],
      baseConfig(),
      {
        createClient: () => client,
        stdout: stdout.stream,
        stderr: stderr.stream,
      },
    );
    expect(code).toBe(0);
    expect(runFuguCompletion).toHaveBeenCalledWith({
      model: "uriel/council",
      messages: [{ role: "user", content: "Pick runtime" }],
      stream: false,
      uriel_group_id: "g-1",
    });
    const out = stripAnsi(stdout.read());
    expect(out).toContain("Use Node 24 built-ins");
    expect(out).toContain("Agreement: majority");
    expect(out).toContain("Dissent:");
    expect(out).toContain("Check older runtimes");
  });

  it("launches attach target directly and forwards tui to runTui", async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const attachFn = vi.fn(async () => ({ exitCode: 0, signal: null }));

    const attachCode = await runCli(["attach", "claude"], baseConfig(), {
      attachFn,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(attachCode).toBe(0);
    expect(attachFn).toHaveBeenCalledWith("claude", [], { env: { PATH: "/usr/bin" } });

    const runTui = vi.fn(async () => {});
    const tuiCode = await runCli(["tui"], baseConfig(), {
      createClient: vi.fn(() => ({}) as UrielClient),
      runTui,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(tuiCode).toBe(0);
    expect(runTui).toHaveBeenCalledTimes(1);
  });
});
