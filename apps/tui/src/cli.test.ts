import {
  renderDotSpriteBraille,
  renderDotSpriteInline,
  type OpenAiChatResponse,
  type ShellSnapshot,
} from "@chorus/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AskServer } from "@/bootstrap/joinServer.js";
import { DataFolderInUse } from "@/bootstrap/serverProcess.js";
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
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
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
  it("parses the workbench by default, the dashboard subcommand, status, and --help", () => {
    expect(parseCliArgs([])).toEqual({ kind: "workbench" });
    expect(parseCliArgs(["tui"])).toEqual({ kind: "workbench" });
    expect(parseCliArgs(["dashboard"])).toEqual({ kind: "dashboard" });
    expect(parseCliArgs(["workbench", "--no-start"])).toEqual({
      kind: "workbench",
      noStart: true,
    });
    expect(parseCliArgs(["status", "--url", "http://127.0.0.1:3001/"])).toEqual({
      kind: "status",
      serverUrlOverride: "http://127.0.0.1:3001",
    });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
  });

  it("parses --continue, --resume and rejects both at once", () => {
    expect(parseCliArgs(["--continue"])).toEqual({ kind: "workbench", continueSession: true });
    expect(parseCliArgs(["-c"])).toEqual({ kind: "workbench", continueSession: true });
    expect(parseCliArgs(["--resume"])).toEqual({ kind: "workbench", resumePicker: true });
    expect(parseCliArgs(["-r"])).toEqual({ kind: "workbench", resumePicker: true });
    expect(parseCliArgs(["--resume", "abc123"])).toEqual({
      kind: "workbench",
      resumeThreadId: "abc123",
    });
    expect(parseCliArgs(["-r", "abc123", "--no-start"])).toEqual({
      kind: "workbench",
      noStart: true,
      resumeThreadId: "abc123",
    });
    expect(() => parseCliArgs(["--continue", "--resume"])).toThrow(CliUsageError);
    expect(() => parseCliArgs(["-c", "-r", "abc"])).toThrow(CliUsageError);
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
      uploadAttachment: vi.fn(async () => {
        throw new Error("not used in this test");
      }),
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
      uploadAttachment: vi.fn(async () => {
        throw new Error("not used in this test");
      }),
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

  it("passes the launch folder and mode through to the workbench", async () => {
    const stdout = captureStream();
    const stderr = captureStream();
    const runWorkbench = vi.fn(async () => {});
    const createClient = vi.fn(() => ({}) as UrielClient);

    await runCli(["--continue"], baseConfig(), {
      createClient,
      runWorkbench,
      cwd: "C:\\work\\app",
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(runWorkbench).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      cwd: "C:\\work\\app",
      mode: "continue",
    });

    await runCli(["--resume", "abc123"], baseConfig(), {
      createClient,
      runWorkbench,
      cwd: "C:\\work\\app",
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(runWorkbench).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      cwd: "C:\\work\\app",
      mode: "resume",
      threadId: "abc123",
    });

    await runCli([], baseConfig(), {
      createClient,
      runWorkbench,
      cwd: "C:\\work\\app",
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(runWorkbench).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      cwd: "C:\\work\\app",
    });
  });

  it("launches attach target directly, the workbench by default, and the dashboard on request", async () => {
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

    const runWorkbench = vi.fn(async () => {});
    const workbenchCode = await runCli([], baseConfig(), {
      createClient: vi.fn(() => ({}) as UrielClient),
      runWorkbench,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(workbenchCode).toBe(0);
    expect(runWorkbench).toHaveBeenCalledTimes(1);

    const runDashboard = vi.fn(async () => {});
    const dashboardCode = await runCli(["dashboard"], baseConfig(), {
      createClient: vi.fn(() => ({}) as UrielClient),
      runDashboard,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    expect(dashboardCode).toBe(0);
    expect(runDashboard).toHaveBeenCalledTimes(1);
  });
});

describe("the server uriel starts itself", () => {
  let dataDir = "";
  const localConfig = (): TuiConfig => ({
    ...baseConfig(),
    env: { ...baseConfig().env, APP_DATA_DIR: dataDir },
    explicitUrl: false,
    autoStart: true,
  });

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "uriel-cli-"));
  });

  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  function startedServer(stop: () => Promise<boolean>) {
    return {
      serverUrl: "http://127.0.0.1:5555",
      sessionToken: "own-token",
      port: 5555,
      stop,
      onLost: () => undefined,
    };
  }

  function deps(stop: () => Promise<boolean>) {
    const stderr = captureStream();
    return {
      createClient: vi.fn(() => ({}) as UrielClient),
      askServerFn: vi.fn<AskServer>(async () => "silent"),
      findServerEntryFn: () => "C:\\uriel\\apps\\server\\dist\\index.js",
      startServerFn: vi.fn(async () => startedServer(stop)),
      stdout: captureStream().stream,
      stderr: stderr.stream,
      readStderr: stderr.read,
    };
  }

  it("connects with the server's own address and token and waits until it has stopped", async () => {
    const order: string[] = [];
    const cliDeps = deps(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("stopped");
      return true;
    });
    const code = await runCli([], localConfig(), {
      ...cliDeps,
      runWorkbench: async (config) => {
        order.push(`${config.serverUrl} ${config.sessionToken}`);
      },
    });
    expect(code).toBe(0);
    expect(order).toEqual(["http://127.0.0.1:5555 own-token", "stopped"]);
    expect(cliDeps.readStderr()).toBe("");
  });

  it("says where it looked and what to do when there is no server, instead of an empty screen", async () => {
    const cliDeps = { ...deps(async () => true), findServerEntryFn: () => null };
    const runWorkbench = vi.fn(async () => {});
    await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(1);
    expect(runWorkbench).not.toHaveBeenCalled();
    expect(cliDeps.readStderr()).toMatch(/server[\\/]dist[\\/]index\.js/);
    expect(cliDeps.readStderr()).toMatch(/pnpm run build[\s\S]*APP_SERVER_ENTRY[\s\S]*--url/);
  });

  it("names a wrong APP_SERVER_ENTRY", async () => {
    const cliDeps = { ...deps(async () => true), findServerEntryFn: () => null };
    const config = { ...localConfig(), serverEntry: "D:\\gone\\index.js" };
    await expect(runCli([], config, { ...cliDeps, runWorkbench: async () => {} })).resolves.toBe(1);
    expect(cliDeps.readStderr()).toBe(
      "APP_SERVER_ENTRY names a file that does not exist: D:\\gone\\index.js\n",
    );
  });

  it("reports a server that would not start, instead of an empty screen", async () => {
    const cliDeps = {
      ...deps(async () => true),
      startServerFn: async () => {
        throw new Error("port in use");
      },
    };
    const runWorkbench = vi.fn(async () => {});
    await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(1);
    expect(runWorkbench).not.toHaveBeenCalled();
    expect(cliDeps.readStderr()).toBe("Could not start the Uriel server: port in use\n");
  });

  const ALREADY_OPEN =
    'Uriel is already open. Close it, or switch on "Let a terminal on this computer join" in its settings, and try again.\n';
  const invitation = { port: 5123, pid: process.pid, key: "k".repeat(43) };
  const invite = (): void =>
    writeFileSync(join(dataDir, "terminal-join.json"), JSON.stringify(invitation));
  /** Uriel is open at the address of the invitation, and nothing answers anywhere else. */
  const askOpenUriel: AskServer = async (url, token) =>
    url !== "http://127.0.0.1:5123" ? "silent" : token === invitation.key ? "accepts" : "refuses";

  it("joins an open Uriel that allows it: starts no server, and does not stop that one", async () => {
    invite();
    const stop = vi.fn(async () => true);
    const cliDeps = { ...deps(stop), askServerFn: askOpenUriel };
    const used: string[] = [];
    const code = await runCli([], localConfig(), {
      ...cliDeps,
      runWorkbench: async (config) => {
        used.push(`${config.serverUrl} ${config.sessionToken}`);
      },
    });
    expect(code).toBe(0);
    expect(used).toEqual([`http://127.0.0.1:5123 ${invitation.key}`]);
    expect(cliDeps.startServerFn).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(cliDeps.readStderr()).toBe("");
  });

  it("joins one that was still starting when it looked first", async () => {
    const startServerFn = vi.fn(async () => {
      invite();
      throw new DataFolderInUse("Uriel is already open", true);
    });
    const cliDeps = { ...deps(async () => true), askServerFn: askOpenUriel, startServerFn };
    const runWorkbench = vi.fn(async () => {});
    await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(0);
    expect(startServerFn).toHaveBeenCalledOnce();
    expect(runWorkbench).toHaveBeenCalledOnce();
  });

  it("says what to do when the data folder stays in use, whoever has it", async () => {
    for (const [byUriel, said] of [
      [true, ALREADY_OPEN],
      [false, "An older Uriel has it open; close it and try again.\n"],
    ] as const) {
      const cliDeps = {
        ...deps(async () => true),
        startServerFn: async () => {
          throw new DataFolderInUse("An older Uriel has it open; close it and try again.", byUriel);
        },
      };
      const runWorkbench = vi.fn(async () => {});
      await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(1);
      expect(runWorkbench).not.toHaveBeenCalled();
      expect(cliDeps.readStderr()).toBe(said);
    }
  });

  it("does not open a screen on a server that wants another token", async () => {
    const cliDeps = { ...deps(async () => true), askServerFn: async () => "refuses" as const };
    const runWorkbench = vi.fn(async () => {});
    await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(1);
    expect(runWorkbench).not.toHaveBeenCalled();
    expect(cliDeps.startServerFn).not.toHaveBeenCalled();
    expect(cliDeps.readStderr()).toBe(
      ALREADY_OPEN.replace(
        "\n",
        " An older Uriel does not have this setting and has to be closed.\n",
      ),
    );
  });

  it("does not ask for a setting that is on when the open Uriel does not answer", async () => {
    invite();
    for (const onUsualPort of ["silent", "refuses"] as const) {
      const cliDeps = {
        ...deps(async () => true),
        askServerFn: async (url: string) =>
          url === "http://127.0.0.1:5123" ? "silent" : onUsualPort,
        startServerFn: async () => {
          throw new DataFolderInUse("Uriel is already open", true);
        },
      };
      const runWorkbench = vi.fn(async () => {});
      await expect(runCli([], localConfig(), { ...cliDeps, runWorkbench })).resolves.toBe(1);
      expect(runWorkbench).not.toHaveBeenCalled();
      expect(cliDeps.readStderr()).toBe(
        "Uriel is already open, but it does not answer. Try again in a moment, or close it first.\n",
      );
    }
  });

  it("stops the server when the screen fails, and still reports the failure", async () => {
    const stop = vi.fn(async () => true);
    await expect(
      runCli([], localConfig(), {
        ...deps(stop),
        runWorkbench: async () => {
          throw new Error("screen failed");
        },
      }),
    ).rejects.toThrow("screen failed");
    expect(stop).toHaveBeenCalledOnce();
  });

  it("says that it is stopping when that takes a moment, and when it did not work", async () => {
    const cliDeps = deps(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return false;
    });
    await runCli([], localConfig(), { ...cliDeps, runWorkbench: async () => {} });
    expect(cliDeps.readStderr()).toMatch(/Stopping Uriel and its agents/);
    expect(cliDeps.readStderr()).toMatch(/did not stop/);
  });
});
