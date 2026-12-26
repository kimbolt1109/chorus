import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ConflictError,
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
  buildHermesArgs,
  createHermesAdapter,
} from "@/infrastructure/providers/hermes/hermesAdapter.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

class FakeCliProcess implements CliProcess {
  readonly pid = 4100;
  readonly exited: Promise<CliExit>;
  stderr = "";
  stdinClosed = false;
  terminated = false;

  private readonly queue = new AsyncQueue<string>();
  private resolveExit!: (exit: CliExit) => void;
  private ended = false;

  constructor() {
    this.exited = new Promise<CliExit>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get lines(): AsyncIterable<string> {
    return this.queue;
  }

  write(): void {}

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
    id: "hermes",
    kind: "hermes",
    label: "Hermes",
    binaryPath: process.execPath,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
    ...overrides,
  };
}

function makeOptions(overrides: Partial<OpenSessionOptions> = {}): OpenSessionOptions {
  return {
    cwd: process.cwd(),
    model: { model: "hermes-3-llama-3.1-70b" },
    mode: "full",
    ...overrides,
  };
}

describe("hermesAdapter", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates profile kind and builds `-z <prompt> -m <model>` args", () => {
    expect(() => createHermesAdapter(makeProfile({ kind: "qwen" }), depsStub())).toThrow(
      ValidationError,
    );
    expect(buildHermesArgs("Summarize diff", "hermes-4")).toEqual([
      "-z",
      "Summarize diff",
      "-m",
      "hermes-4",
    ]);
  });

  it("probes binary on PATH via `hermes --version` and handles missing/failing binaries", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "chorus-hermes-path-"));
    tempDirs.push(binDir);
    const exeName = process.platform === "win32" ? "hermes.exe" : "hermes";
    const fakeBin = join(binDir, exeName);
    writeFileSync(fakeBin, "");

    const spawned: SpawnCliOptions[] = [];
    const adapter = createHermesAdapter(
      makeProfile({ binaryPath: null }),
      depsStub({
        env: { PATH: binDir },
        spawn: (opts) => {
          spawned.push(opts);
          const proc = new FakeCliProcess();
          proc.pushLine("hermes-cli 0.9.4");
          proc.finish(0);
          return proc;
        },
      }),
    );

    const status = await adapter.probe();
    expect(status).toEqual({
      profileId: "hermes",
      installed: true,
      version: "0.9.4",
      signedIn: "unknown",
      binaryPath: fakeBin,
      models: [],
      warnings: [],
      checkedAt: "2026-12-05T20:00:00.000Z",
    });
    expect(spawned.map((s) => [s.command, ...s.args])).toEqual([[fakeBin, "--version"]]);
    await expect(adapter.readQuota()).resolves.toBeNull();

    const missing = createHermesAdapter(
      makeProfile({ binaryPath: null }),
      depsStub({ env: { PATH: "" } }),
    );
    const missingStatus = await missing.probe();
    expect(missingStatus.installed).toBe(false);
    expect(missingStatus.binaryPath).toBeNull();

    const failing = createHermesAdapter(
      makeProfile(),
      depsStub({
        spawn: () => {
          const proc = new FakeCliProcess();
          proc.stderr = "token=abcsecret9999 failure";
          proc.finish(1);
          return proc;
        },
      }),
    );
    const failingStatus = await failing.probe();
    expect(failingStatus.installed).toBe(true);
    expect(failingStatus.version).toBeNull();
    expect(failingStatus.warnings[0]).toContain("--version failed (exit 1)");
    expect(failingStatus.warnings[0]).not.toContain("abcsecret9999");
  });

  it("streams output into assistant text items and applies setModel on subsequent turns", async () => {
    const spawned: SpawnCliOptions[] = [];
    let callCount = 0;

    const adapter = createHermesAdapter(
      makeProfile({ binaryPath: "/fake/hermes" }),
      depsStub({
        spawn: (opts) => {
          spawned.push(opts);
          callCount += 1;
          const proc = new FakeCliProcess();
          if (callCount === 1) {
            proc.pushLine("\x1b[32mLine one\x1b[0m");
            proc.pushLine("Line two");
          } else {
            proc.pushLine("Second model response");
          }
          proc.finish(0);
          return proc;
        },
      }),
    );

    const session = await adapter.open(makeOptions());
    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "First prompt", attachments: [] });
    await expect(session.steer({ text: "x", attachments: [] })).rejects.toThrow(UnsupportedError);
    await waitForCount(events, "turn.terminal", 1);

    await session.setModel({ model: "hermes-4-405b" });
    await session.startTurn({ text: "Second prompt", attachments: [] });
    await waitForCount(events, "turn.terminal", 2);

    await session.close();
    await draining;

    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);
    expect(spawned.map((s) => s.args)).toEqual([
      ["-z", "First prompt", "-m", "hermes-3-llama-3.1-70b"],
      ["-z", "Second prompt", "-m", "hermes-4-405b"],
    ]);

    const settledMessages = events.filter(
      (e): e is Extract<AdapterEvent, { type: "item.updated" }> =>
        e.type === "item.updated" && e.item.type === "assistant_message" && !e.item.streaming,
    );
    expect(settledMessages.map((e) => e.item)).toEqual([
      {
        id: "id-1",
        type: "assistant_message",
        status: "completed",
        text: "Line one\nLine two",
        streaming: false,
      },
      {
        id: "id-2",
        type: "assistant_message",
        status: "completed",
        text: "Second model response",
        streaming: false,
      },
    ]);
  });

  it.each(["plan", "ask", "edits", "auto"] as const)(
    "refuses a thread in %s mode, and names the command that opens it",
    async (mode) => {
      const adapter = createHermesAdapter(makeProfile({ binaryPath: "/fake/hermes" }), depsStub());
      // The control for the mode is off in the apps when a provider has only one.
      await expect(adapter.open(makeOptions({ mode }))).rejects.toThrow(
        /Type \/full to give this thread Full access/,
      );
    },
  );

  it("supports interrupt/cancel mid-turn and keeps the session reusable", async () => {
    const procs: FakeCliProcess[] = [];
    const adapter = createHermesAdapter(
      makeProfile({ binaryPath: "/fake/hermes" }),
      depsStub({
        spawn: () => {
          const proc = new FakeCliProcess();
          procs.push(proc);
          if (procs.length === 1) {
            proc.pushLine("Partial answer");
          } else {
            proc.pushLine("Recovered");
            proc.finish(0);
          }
          return proc;
        },
      }),
    );

    const session = await adapter.open(makeOptions());
    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "Cancel me", attachments: [] });
    await expect(session.startTurn({ text: "Busy", attachments: [] })).rejects.toThrow(
      ConflictError,
    );
    await session.interrupt();

    expect(procs[0]?.terminated).toBe(true);
    expect(events.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });

    await session.startTurn({ text: "Next turn", attachments: [] });
    await waitForCount(events, "turn.terminal", 2);
    await session.close();
    await draining;

    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);
  });

  it("handles startup abort and non-zero process exit cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = createHermesAdapter(makeProfile({ binaryPath: "/fake/hermes" }), depsStub());
    await expect(adapter.open(makeOptions({ signal: controller.signal }))).rejects.toThrow(
      ProviderError,
    );

    const failAdapter = createHermesAdapter(
      makeProfile({ binaryPath: "/fake/hermes" }),
      depsStub({
        spawn: () => {
          const proc = new FakeCliProcess();
          proc.pushLine("Before crash");
          proc.stderr = "fatal error authorization=Bearer topsecretvalue123";
          proc.finish(1);
          return proc;
        },
      }),
    );

    const session = await failAdapter.open(makeOptions());
    await session.startTurn({ text: "Crash", attachments: [] });
    const events = await collectEvents(session.events, () => false, 2_000);

    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
    expect(events.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "failed",
      sessionReusable: false,
    });
    expect(events.some((e) => e.type === "session.updated" && e.status === "error")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("topsecretvalue123");
    await session.close();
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
