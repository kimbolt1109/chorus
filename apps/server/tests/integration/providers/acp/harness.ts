import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import type {
  AdapterEvent,
  OpenSessionOptions,
  ProviderProfile,
  ProviderSession,
} from "@chorus/core";

import {
  spawnCli,
  type CliProcess,
  type SpawnCliOptions,
} from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import type { Logger } from "@/lib/logger.js";
import { fakeCliCommand, loadTranscript } from "@tests/support/transcript.js";

const FIXTURES = fileURLToPath(new URL("../../../fixtures/acp/", import.meta.url));

export const SESSION_CWD = "C:\\lab\\agy";
export const FIXED_NOW = "2026-12-05T20:00:00.000Z";
export const AGY_BINARY = "C:\\fake\\bin\\agy.EXE";
export const OPENCODE_BINARY = "C:\\fake\\bin\\opencode.exe";
export const GENERIC_BINARY = "C:\\fake\\bin\\acp-agent.exe";

/** The command line one spawn must have; `args` may depend on the harness's data directory. */
export interface ExpectedSpawn {
  command: string;
  args: string[] | ((dataDir: string) => string[]);
}

export function agySpawn(level: "strict" | "request-review" | "always-proceed"): ExpectedSpawn {
  return {
    command: AGY_BINARY,
    args: (dataDir) => [
      "acp",
      "--gemini-dir",
      join(dataDir, "agy", "agy-main", level),
      "--app-data-dir",
      "antigravity-acp",
    ],
  };
}

export const OPENCODE_SPAWN: ExpectedSpawn = { command: OPENCODE_BINARY, args: ["acp"] };
export const GENERIC_SPAWN: ExpectedSpawn = { command: GENERIC_BINARY, args: ["acp"] };

export function agyProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "agy-main",
    kind: "acp",
    label: "Antigravity",
    binaryPath: AGY_BINARY,
    enabled: true,
    flavor: "agy",
    lean: false,
    maxConcurrentSessions: 2,
    ...overrides,
  };
}

export function openOptions(overrides: Partial<OpenSessionOptions> = {}): OpenSessionOptions {
  return {
    cwd: SESSION_CWD,
    model: { model: "claude-sonnet-5-5", effort: "low" },
    mode: "ask",
    ...overrides,
  };
}

export interface LogLine {
  level: string;
  message: string;
  fields: Record<string, unknown> | undefined;
}

export interface Harness {
  deps: AdapterDeps;
  dataDir: string;
  workDir: string;
  /** Every spawn the adapter requested, in order, before the fake CLI replaced the command. */
  spawned: SpawnCliOptions[];
  /** The processes that were started, in order. */
  processes: CliProcess[];
  logs: LogLine[];
  cleanup: () => Promise<void>;
}

export interface HarnessOptions {
  /** Transcript names (tests/fixtures/acp) handed out to successive spawns. */
  transcripts: string[];
  /** The command and argv of each spawn, in order; a spawn that differs fails the test. */
  spawns: ExpectedSpawn[];
  /** Wraps each started process, e.g. to inject stdout noise. */
  decorate?: (proc: CliProcess, index: number) => CliProcess;
  env?: Record<string, string | undefined>;
}

export function transcriptPath(name: string): string {
  return join(FIXTURES, `${name}.ndjson`);
}

/** The text of every session/prompt the transcript expects the adapter to send, in order. */
export function promptTexts(name: string): string[] {
  const texts: string[] = [];
  for (const record of loadTranscript(transcriptPath(name))) {
    if (record.type !== "expect_outbound") continue;
    const frame = record.frame as { method?: unknown; params?: { prompt?: unknown } };
    if (frame.method !== "session/prompt" || !Array.isArray(frame.params?.prompt)) continue;
    const first = frame.params.prompt[0] as { text?: unknown } | undefined;
    if (typeof first?.text === "string") texts.push(first.text);
  }
  return texts;
}

/** Every process exited 0: the fake CLI only does that when each expected frame matched. */
export async function exitCodes(harness: Harness): Promise<Array<number | null>> {
  return Promise.all(harness.processes.map(async (proc) => (await proc.exited).code));
}

export function createHarness(options: HarnessOptions): Harness {
  const root = mkdtempSync(join(tmpdir(), "chorus-acp-"));
  const dataDir = join(root, "data");
  const workDir = join(root, "work");
  mkdirSync(workDir, { recursive: true });
  const spawned: SpawnCliOptions[] = [];
  const processes: CliProcess[] = [];
  const logs: LogLine[] = [];
  let nextId = 0;

  const record =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      logs.push({ level, message, fields });
    };
  const logger: Logger = {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };

  const deps: AdapterDeps = {
    env: { PATH: "C:\\fake\\bin", HOME: root, ...options.env },
    dataDir,
    clock: () => FIXED_NOW,
    newId: () => `id-${(nextId += 1)}`,
    logger,
    spawn: (spec) => {
      const index = spawned.length;
      spawned.push(spec);
      const expected = options.spawns[index];
      if (expected === undefined) {
        throw new Error(`unexpected spawn #${index + 1}: ${spec.command} ${spec.args.join(" ")}`);
      }
      expect(spec.command).toBe(expected.command);
      expect(spec.args).toEqual(
        typeof expected.args === "function" ? expected.args(dataDir) : expected.args,
      );
      const name = options.transcripts[index];
      if (name === undefined) throw new Error(`no transcript for spawn #${index + 1}`);
      const started = spawnCli({ ...fakeCliCommand(transcriptPath(name)), cwd: workDir, env: {} });
      const proc = options.decorate?.(started, index) ?? started;
      processes.push(proc);
      return proc;
    },
  };

  return {
    deps,
    dataDir,
    workDir,
    spawned,
    processes,
    logs,
    cleanup: async () => {
      for (const proc of processes) await proc.terminate(0).catch(() => undefined);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

/** Reads a session's single-consumer event stream into an array tests can wait on. */
export class EventLog {
  readonly events: AdapterEvent[] = [];
  readonly ended: Promise<void>;
  private waiters: Array<() => void> = [];
  private done = false;

  constructor(session: Pick<ProviderSession, "events">) {
    this.ended = this.pump(session.events);
  }

  /** Resolves with the first event at or after `from` that satisfies `test`. */
  async waitFor(
    test: (event: AdapterEvent) => boolean,
    options: { from?: number; timeoutMs?: number } = {},
  ): Promise<AdapterEvent> {
    const deadline = Date.now() + (options.timeoutMs ?? 20_000);
    let cursor = options.from ?? 0;
    for (;;) {
      for (; cursor < this.events.length; cursor += 1) {
        const event = this.events[cursor];
        if (event !== undefined && test(event)) return event;
      }
      if (this.done) throw new Error(`the event stream ended; saw ${this.describe()}`);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timed out waiting for an event; saw ${this.describe()}`);
      await this.nextChange(remaining);
    }
  }

  /** The nth (1-based) `turn.terminal`. */
  async terminal(nth = 1): Promise<Extract<AdapterEvent, { type: "turn.terminal" }>> {
    let seen = 0;
    const event = await this.waitFor((e) => e.type === "turn.terminal" && (seen += 1) === nth);
    if (event.type !== "turn.terminal") throw new Error("unreachable");
    return event;
  }

  of<T extends AdapterEvent["type"]>(type: T): Array<Extract<AdapterEvent, { type: T }>> {
    return this.events.filter((e): e is Extract<AdapterEvent, { type: T }> => e.type === type);
  }

  /** The latest snapshot of every item, in first-seen order. */
  items(): Array<Extract<AdapterEvent, { type: "item.updated" }>["item"]> {
    const latest = new Map<string, Extract<AdapterEvent, { type: "item.updated" }>["item"]>();
    for (const event of this.events) {
      if (event.type === "item.updated") latest.set(event.item.id, event.item);
    }
    return [...latest.values()];
  }

  private async pump(source: AsyncIterable<AdapterEvent>): Promise<void> {
    try {
      for await (const event of source) {
        this.events.push(event);
        this.wake();
      }
    } finally {
      this.done = true;
      this.wake();
    }
  }

  private wake(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  private nextChange(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private describe(): string {
    return this.events
      .slice(-6)
      .map((event) => event.type)
      .join(", ");
  }
}

/** Wraps a process so extra raw lines appear on its stdout before the real ones. */
export function withStdoutNoise(proc: CliProcess, noise: string[]): CliProcess {
  return {
    get pid() {
      return proc.pid;
    },
    get exited() {
      return proc.exited;
    },
    lines: (async function* () {
      for (const line of noise) yield line;
      for await (const line of proc.lines) yield line;
    })(),
    write: (line) => proc.write(line),
    closeStdin: () => proc.closeStdin(),
    stderrTail: () => proc.stderrTail(),
    terminate: (graceMs) => proc.terminate(graceMs),
  };
}
