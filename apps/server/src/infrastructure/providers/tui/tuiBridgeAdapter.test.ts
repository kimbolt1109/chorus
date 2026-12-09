import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ProviderError,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
  type OpenSessionOptions,
  type ProviderProfile,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { CliExit, CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import {
  cleanTuiOutput,
  createTuiBridgeAdapter,
} from "@/infrastructure/providers/tui/tuiBridgeAdapter.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

class FakeCliProcess implements CliProcess {
  readonly pid = 5200;
  readonly written: string[] = [];
  readonly exited: Promise<CliExit>;
  stderr = "";
  terminated = false;
  stdinClosed = false;

  private readonly queue = new AsyncQueue<string>();
  private resolveExit!: (exit: CliExit) => void;
  private ended = false;

  constructor(private readonly onWrite?: (line: string, proc: FakeCliProcess) => void) {
    this.exited = new Promise<CliExit>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get lines(): AsyncIterable<string> {
    return this.queue;
  }

  write(line: string): void {
    this.written.push(line);
    this.onWrite?.(line, this);
  }

  closeStdin(): void {
    this.stdinClosed = true;
  }

  stderrTail(): string {
    return this.stderr;
  }

  pushLine(line: string): void {
    if (!this.ended) this.queue.push(line);
  }

  finish(code: number | null = 0, signal: string | null = null): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.end();
    this.resolveExit({ code, signal });
  }

  async terminate(): Promise<CliExit> {
    this.terminated = true;
    this.finish(0, "SIGTERM");
    return this.exited;
  }
}

function makeProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "aider",
    kind: "tui",
    label: "Aider",
    binaryPath: null,
    enabled: true,
    tuiCommand: ["aider", "--no-auto-commits"],
    lean: false,
    maxConcurrentSessions: 2,
    ...overrides,
  };
}

function makeOptions(overrides: Partial<OpenSessionOptions> = {}): OpenSessionOptions {
  return {
    cwd: process.cwd(),
    model: { model: "default" },
    mode: "auto",
    ...overrides,
  };
}

describe("tuiBridgeAdapter", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates profile kind and strips VT/ANSI control characters cleanly", () => {
    expect(() => createTuiBridgeAdapter(makeProfile({ kind: "hermes" }), depsStub())).toThrow(
      ValidationError,
    );

    expect(cleanTuiOutput("\x1b[32mApplied\x1b[0m edit")).toBe("Applied edit");
    expect(cleanTuiOutput("\x1b]0;Window Title\x07\x1b[1;34mReady\x1b[0m\r")).toBe("Ready");
    expect(cleanTuiOutput("Thinking...\r\x1b[KDone")).toBe("Done");
  });

  it("probes binary existence across tuiCommand PATH lookup, binaryPath override, and missing config", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "chorus-tui-path-"));
    tempDirs.push(binDir);
    const exeName = process.platform === "win32" ? "aider.exe" : "aider";
    const fakeAider = join(binDir, exeName);
    writeFileSync(fakeAider, "");

    let spawnedCount = 0;
    const adapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["aider", "--no-auto-commits"] }),
      depsStub({
        env: { PATH: binDir },
        spawn: () => {
          spawnedCount += 1;
          return new FakeCliProcess();
        },
      }),
    );
    const status = await adapter.probe();
    expect(status).toEqual({
      profileId: "aider",
      installed: true,
      version: null,
      signedIn: "unknown",
      binaryPath: fakeAider,
      models: [],
      warnings: [],
      checkedAt: "2026-12-05T20:00:00.000Z",
    });
    expect(spawnedCount).toBe(0);
    await expect(adapter.readQuota()).resolves.toBeNull();

    const unconfigured = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: [], binaryPath: null }),
      depsStub(),
    );
    const missingConfigStatus = await unconfigured.probe();
    expect(missingConfigStatus.installed).toBe(false);
    expect(missingConfigStatus.warnings[0]).toContain("no tuiCommand");

    const missingBinary = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["pi"], binaryPath: null }),
      depsStub({ env: { PATH: "" } }),
    );
    const missingStatus = await missingBinary.probe();
    expect(missingStatus.installed).toBe(false);
  });

  it("injects prompts via stdin across turns using turnEndMarker or idleSettleMs", async () => {
    const spawned: SpawnCliOptions[] = [];
    const adapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/cursor-agent", "--interactive"] }),
      depsStub({
        spawn: (opts) => {
          spawned.push(opts);
          return new FakeCliProcess((line, proc) => {
            proc.pushLine(`\x1b[36mReply to ${line}\x1b[0m`);
            proc.pushLine("<<<TURN_END>>>");
          });
        },
      }),
      { turnEndMarker: "<<<TURN_END>>>" },
    );

    const session = await adapter.open(makeOptions());
    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "first", attachments: [] });
    await waitForCount(events, "turn.terminal", 1);

    await session.startTurn({ text: "second", attachments: [] });
    await waitForCount(events, "turn.terminal", 2);

    await session.close();
    await draining;

    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({
      command: "/fake/cursor-agent",
      args: ["--interactive"],
    });
    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);
    const finalMessages = events.flatMap((e) =>
      e.type === "item.updated" && e.item.type === "assistant_message" && !e.item.streaming
        ? [e.item]
        : [],
    );
    expect(finalMessages.map((item) => item.text)).toEqual(["Reply to first", "Reply to second"]);

    // Idle settle mode when no turnEndMarker is configured.
    const idleAdapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/pi"] }),
      depsStub({
        spawn: () =>
          new FakeCliProcess((line, proc) => {
            proc.pushLine(`idle:${line}`);
          }),
      }),
      { idleSettleMs: 20 },
    );
    const idleSession = await idleAdapter.open(makeOptions());
    await idleSession.startTurn({ text: "ping", attachments: [] });
    const idleEvents = await collectEvents(
      idleSession.events,
      (e) => e.type === "turn.terminal",
      2_000,
    );
    expect(idleEvents.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "completed",
      sessionReusable: true,
    });
    await idleSession.close();
  });

  it("injects prompts via CLI args with {prompt} placeholder or promptFlag and modelFlag", async () => {
    const spawned: SpawnCliOptions[] = [];
    const adapter = createTuiBridgeAdapter(
      makeProfile({
        id: "gemini",
        label: "Gemini CLI",
        tuiCommand: ["/fake/gemini", "--model", "{model}", "-p", "{prompt}"],
      }),
      depsStub({
        spawn: (opts) => {
          spawned.push(opts);
          const proc = new FakeCliProcess();
          proc.pushLine("\x1b[33mArg response\x1b[0m");
          proc.finish(0);
          return proc;
        },
      }),
    );

    expect(adapter.capabilities().supportsModelSwitch).toBe(true);
    const session = await adapter.open(makeOptions({ model: { model: "gemini-3" } }));
    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "hello cli", attachments: [] });
    await waitForCount(events, "turn.terminal", 1);

    await session.setModel({ model: "gemini-4" });
    await session.startTurn({ text: "next cli", attachments: [] });
    await waitForCount(events, "turn.terminal", 2);

    await session.close();
    await draining;

    expect(spawned.map((s) => s.args)).toEqual([
      ["--model", "gemini-3", "-p", "hello cli"],
      ["--model", "gemini-4", "-p", "next cli"],
    ]);
    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);

    const flaggedSpawned: SpawnCliOptions[] = [];
    const flaggedAdapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/opencode", "run"] }),
      depsStub({
        spawn: (opts) => {
          flaggedSpawned.push(opts);
          const proc = new FakeCliProcess();
          proc.pushLine("ok");
          proc.finish(0);
          return proc;
        },
      }),
      { promptDelivery: "arg", promptFlag: "--prompt", modelFlag: "-m" },
    );
    const flaggedSession = await flaggedAdapter.open(makeOptions({ model: { model: "oc-1" } }));
    await flaggedSession.startTurn({ text: "run it", attachments: [] });
    await collectEvents(flaggedSession.events, (e) => e.type === "turn.terminal", 2_000);
    await flaggedSession.close();
    expect(flaggedSpawned[0]?.args).toEqual(["run", "-m", "oc-1", "--prompt", "run it"]);
  });

  it("supports interrupt in both stdin and arg modes, plus startup abort and crash handling", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortedAdapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/aider"] }),
      depsStub(),
    );
    await expect(abortedAdapter.open(makeOptions({ signal: controller.signal }))).rejects.toThrow(
      ProviderError,
    );

    // Interrupt in arg mode terminates active process and stays reusable.
    const argProcs: FakeCliProcess[] = [];
    const argAdapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/gemini", "-p", "{prompt}"] }),
      depsStub({
        spawn: () => {
          const proc = new FakeCliProcess();
          argProcs.push(proc);
          proc.pushLine("Working...");
          return proc;
        },
      }),
    );
    const argSession = await argAdapter.open(makeOptions());
    await expect(argSession.setMode("plan")).rejects.toThrow(UnsupportedError);
    await argSession.startTurn({ text: "slow", attachments: [] });
    await argSession.interrupt();
    expect(argProcs[0]?.terminated).toBe(true);
    await argSession.close();

    // Crash mid-turn in stdin mode settles cleanly with redacted stderr.
    let stdinProc: FakeCliProcess | null = null;
    const crashAdapter = createTuiBridgeAdapter(
      makeProfile({ tuiCommand: ["/fake/aider"] }),
      depsStub({
        spawn: () => {
          stdinProc = new FakeCliProcess((_, proc) => {
            proc.pushLine("partial");
            proc.stderr = "panic api_key=sk-secret-value-abcdef";
            proc.finish(2);
          });
          return stdinProc;
        },
      }),
    );
    const crashSession = await crashAdapter.open(makeOptions());
    await crashSession.startTurn({ text: "crash", attachments: [] });
    const events = await collectEvents(crashSession.events, () => false, 2_000);
    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
    expect(events.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "failed",
      sessionReusable: false,
    });
    expect(JSON.stringify(events)).not.toContain("sk-secret-value");
    await crashSession.close();
  });
});

async function waitForCount(
  events: readonly AdapterEvent[],
  type: AdapterEvent["type"],
  count: number,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (events.filter((e) => e.type === type).length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} ${type} event(s)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
