import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AdapterEventSchema,
  type AdapterEvent,
  type OpenSessionOptions,
  type ProviderProfile,
  type ProviderSession,
  type TurnInput,
} from "@chorus/core";
import { afterEach, expect, vi } from "vitest";

import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import type { CodexTimeouts } from "@/infrastructure/providers/codex/codexSession.js";
import { nodeScript } from "@tests/support/nodeScript.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";
import { fakeCliCommand, withCwd } from "@tests/support/transcript.js";

/** A folder without project rules, as in the recordings. This repository has a CLAUDE.md. */
export const CWD = tmpdir();
export const DEFAULT_CWD = dirname(process.execPath);
export const NOW = "2026-12-05T17:00:00.000Z";
export const THREAD = "01a246ed-42cf-7901-ac90-6d12094f73f0";
const model = { model: "gpt-6-luna", effort: "low" } as const;
const processes: CliProcess[] = [];

export function input(text: string): TurnInput {
  return { text, attachments: [] };
}

export function start(session: ProviderSession, text = "test"): Promise<void> {
  return session.startTurn(input(text));
}

export function items(events: readonly AdapterEvent[]) {
  return events.flatMap((event) => (event.type === "item.updated" ? [event.item] : []));
}

interface Launch {
  role: "version" | "discovery" | "session";
  fixture?: string;
  mcpOverrides?: string[];
  cwd?: string;
  configReadCwd?: string;
  /** Whether this process starts lean, where that differs from the sessions. */
  lean?: boolean;
}

interface ReplayOptions {
  /** Whether the sessions are expected to start lean. */
  lean?: boolean;
  /** What the profile itself says; the same unless the session asks for lean on its own. */
  profileLean?: boolean;
  spawned?: () => void;
  launches?: Launch[];
  timeouts?: CodexTimeouts;
  beforeInbound?: (line: string) => Promise<void> | undefined;
}

afterEach(async () => {
  await Promise.all(processes.splice(0).map((child) => child.terminate(1500)));
});

/** Holds back the first line from Codex that matches, until released. */
export function holdLine(pattern: RegExp) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    beforeInbound: (line: string) => (pattern.test(line) ? released : undefined),
  };
}

export function replay(
  fixture: string,
  {
    lean = true,
    profileLean = lean,
    spawned,
    launches,
    timeouts,
    beforeInbound,
  }: ReplayOptions = {},
) {
  const probe = fixture === "01-probe" || fixture === "09-killed-discovery";
  const discovery = probe || fixture === "01-quota";
  const lazyDiscovery = launches === undefined && lean && !discovery;
  const expected: Launch[] = launches ?? [
    ...(probe ? [{ role: "version" as const }] : []),
    ...(lazyDiscovery
      ? [{ role: "discovery" as const, fixture: "lean-no-mcp", configReadCwd: CWD }]
      : []),
    {
      role: discovery ? "discovery" : "session",
      fixture,
      configReadCwd: fixture === "01-probe" ? DEFAULT_CWD : undefined,
    },
  ];
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const profile: ProviderProfile = {
    id: "codex-test",
    kind: "codex",
    label: "Codex",
    binaryPath: process.execPath,
    enabled: true,
    lean: profileLean,
    maxConcurrentSessions: 2,
  };
  const env = { CHORUS_REPLAY: "1" };
  const started: CliProcess[] = [];
  const deps: AdapterDeps = {
    env,
    dataDir: CWD,
    clock: () => NOW,
    newId: randomUUID,
    logger,
    spawn(options) {
      expect(options.command).toBe(process.execPath);
      expect(options.env).toEqual(env);
      const launch = expected[started.length];
      if (launch === undefined) throw new Error("Unexpected Codex launch");
      expect(options.cwd).toBe(launch.cwd ?? (launch.role === "session" ? CWD : DEFAULT_CWD));
      expect(options.args).toEqual(
        launch.role === "version"
          ? ["--version"]
          : [
              "app-server",
              "-c",
              "notify=[]",
              ...((launch.lean ?? lean)
                ? [
                    "--disable",
                    "hooks",
                    "--disable",
                    "plugins",
                    "--disable",
                    "apps",
                    "--disable",
                    "computer_use",
                    "--disable",
                    "browser_use",
                    "--disable",
                    "in_app_browser",
                  ]
                : []),
              ...(launch.mcpOverrides ?? []),
            ],
      );
      const transcript = fileURLToPath(
        new URL(`../../../fixtures/codex/${launch.fixture}.ndjson`, import.meta.url),
      );
      const command =
        launch.role === "version"
          ? nodeScript("process.stdout.write('codex-cli 0.173.0\\n')")
          : fakeCliCommand(transcript);
      const child = spawnCli({ ...options, ...command });
      processes.push(child);
      started.push(child);
      if (launch.role === "session") spawned?.();
      const gate = launch.role === "session" ? beforeInbound : undefined;
      return {
        pid: child.pid,
        exited: child.exited,
        lines: {
          async *[Symbol.asyncIterator]() {
            for await (const line of child.lines) {
              if (gate !== undefined) await gate(line);
              // The fake CLI JSON-encodes strings. Reproduce the non-JSON stdout line.
              yield line === '"not JSON from Codex"'
                ? "not JSON from Codex"
                : withCwd(line, options.cwd);
            }
          },
        },
        write: (line) => {
          if (launch.configReadCwd !== undefined) {
            const frame: { method?: string; params?: unknown } = JSON.parse(line);
            if (frame.method === "config/read")
              expect(frame.params).toEqual({ includeLayers: false, cwd: launch.configReadCwd });
          }
          child.write(line);
        },
        closeStdin: () => child.closeStdin(),
        stderrTail: () => child.stderrTail(),
        terminate: (grace) => child.terminate(grace),
      };
    },
  };
  const adapter = createCodexAdapter(profile, deps, timeouts);
  return {
    adapter,
    logger,
    deps,
    profile,
    open: (options: Partial<OpenSessionOptions> = {}) =>
      adapter.open({ cwd: CWD, model, mode: "plan", ...options }),
    async assertExit(codes: number[]) {
      const allCodes = lazyDiscovery && codes.length > 0 ? [0, ...codes] : codes;
      expect(started).toHaveLength(allCodes.length);
      for (const [i, child] of started.entries()) {
        const exit = await child.exited;
        expect(exit.code, child.stderrTail()).toBe(allCodes[i]);
      }
    },
  };
}

export function watch(session: ProviderSession) {
  let events: readonly AdapterEvent[] = [];
  const done = collectEvents(
    session.events,
    (_, seen) => {
      events = seen;
      return false;
    },
    15_000,
  );
  void done.catch(() => undefined);
  return {
    done,
    seen: () => events,
    until: <T extends AdapterEvent["type"]>(type: T, count = 1) =>
      vi.waitFor(
        () => {
          const matching = events.filter(
            (event): event is Extract<AdapterEvent, { type: T }> => event.type === type,
          );
          expect(matching.length).toBeGreaterThanOrEqual(count);
          return matching;
        },
        { timeout: 8000 },
      ),
  };
}

export function assertContract(
  events: readonly AdapterEvent[],
  turns: number,
  background: readonly string[] = [],
): void {
  const backgroundItemIds = new Set(background);
  expect(sessionContractViolations(events, { turns, backgroundItemIds })).toEqual([]);
  for (const event of events)
    expect(AdapterEventSchema.safeParse(event).success, event.type).toBe(true);
}
