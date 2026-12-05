import { randomUUID } from "node:crypto";
import process from "node:process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AdapterEventSchema,
  type AdapterEvent,
  type OpenSessionOptions,
  type ProviderProfile,
  type ProviderSession,
} from "@chorus/core";
import { afterEach, expect, vi } from "vitest";

import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { nodeScript } from "@tests/support/nodeScript.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";
import { fakeCliCommand } from "@tests/support/transcript.js";

export const CWD = fileURLToPath(new URL(".", import.meta.url));
export const NOW = "2026-12-05T17:00:00.000Z";
export const THREAD = "01a246ed-42cf-7901-ac90-6d12094f73f0";
const model = { model: "gpt-6-luna", effort: "low" } as const;
const processes: CliProcess[] = [];

afterEach(async () => {
  await Promise.all(processes.splice(0).map((child) => child.terminate(1500)));
});

export function replay(
  fixture: string,
  { lean = true, spawned }: { lean?: boolean; spawned?: () => void } = {},
) {
  const transcript = fileURLToPath(
    new URL(`../../../fixtures/codex/${fixture}.ndjson`, import.meta.url),
  );
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const profile: ProviderProfile = {
    id: "codex-test",
    kind: "codex",
    label: "Codex",
    binaryPath: process.execPath,
    enabled: true,
    lean,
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
      const version = options.args[0] === "--version";
      const discovery =
        fixture === "01-probe" || fixture === "01-quota" || fixture === "09-killed-discovery";
      expect(options.cwd).toBe(discovery ? dirname(process.execPath) : CWD);
      expect(options.args).toEqual(
        version
          ? ["--version"]
          : [
              "app-server",
              "-c",
              "notify=[]",
              ...(lean
                ? [
                    "--disable",
                    "hooks",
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
            ],
      );
      const command = version
        ? nodeScript("process.stdout.write('codex-cli 0.173.0\\n')")
        : fakeCliCommand(transcript);
      const child = spawnCli({ ...options, ...command });
      processes.push(child);
      started.push(child);
      spawned?.();
      if (fixture !== "08-garbage-and-deletion") return child;
      // The fake CLI JSON-encodes strings. Reproduce the non-JSON stdout line before decoding.
      return {
        pid: child.pid,
        exited: child.exited,
        lines: {
          async *[Symbol.asyncIterator]() {
            for await (const line of child.lines)
              yield line === '"not JSON from Codex"' ? "not JSON from Codex" : line;
          },
        },
        write: (line) => child.write(line),
        closeStdin: () => child.closeStdin(),
        stderrTail: () => child.stderrTail(),
        terminate: (grace) => child.terminate(grace),
      };
    },
  };
  const adapter = createCodexAdapter(profile, deps);
  return {
    adapter,
    logger,
    deps,
    profile,
    open: (options: Partial<OpenSessionOptions> = {}) =>
      adapter.open({ cwd: CWD, model, mode: "plan", ...options }),
    async assertExit(codes: number[]) {
      expect(started).toHaveLength(codes.length);
      for (const [i, child] of started.entries()) {
        const exit = await child.exited;
        expect(exit.code, child.stderrTail()).toBe(codes[i]);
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

export function assertContract(events: readonly AdapterEvent[], turns: number): void {
  expect(sessionContractViolations(events, { turns })).toEqual([]);
  for (const event of events)
    expect(AdapterEventSchema.safeParse(event).success, event.type).toBe(true);
}
