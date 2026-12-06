import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  AdapterEvent,
  OpenSessionOptions,
  ProviderProfile,
  ProviderSession,
} from "@chorus/core";
import { afterEach, beforeEach, expect, vi } from "vitest";

import {
  spawnCli,
  type CliProcess,
  type SpawnCliOptions,
} from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { wireObject, wireString } from "@/infrastructure/providers/claude/claudeWire.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";
import { fakeCliCommand, loadTranscript } from "@tests/support/transcript.js";

export const STREAM_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--replay-user-messages",
  "--permission-prompt-tool",
  "stdio",
];
export const PASSIVE_ARGS = [
  ...STREAM_ARGS,
  "--no-session-persistence",
  "--setting-sources",
  "project,local",
  "--strict-mcp-config",
  "--mcp-config",
  '{"mcpServers":{}}',
];
export const NOW = "2026-12-06T01:00:00.000Z";

let directory: string;
let binary: string;
const processes: CliProcess[] = [];
const sessions: ProviderSession[] = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "chorus-claude-replay-"));
  binary = join(directory, "claude.exe");
  writeFileSync(binary, process.platform === "win32" ? "" : Buffer.from([0x7f, 0x45, 0x4c, 0x46]), {
    mode: 0o700,
  });
});

afterEach(async () => {
  try {
    for (const session of sessions.splice(0)) await session.close();
    for (const process of processes.splice(0)) {
      const exit = await process.terminate(0);
      expect(exit.code, process.stderrTail()).not.toBe(97);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

export function profile(changes: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "claude-test",
    kind: "claude",
    label: "Claude",
    binaryPath: binary,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 1,
    ...changes,
  };
}

export function replay(
  name: string,
  settings: {
    controlIds?: string[];
    extraArgv?: string[];
    model?: string;
    beforeWrite?: (line: string) => void;
    argsFor?: (args: string[]) => string[];
    interruptRequestTimeoutMs?: number;
    interruptResultTimeoutMs?: number;
  } = {},
) {
  const path = fileURLToPath(
    new URL("../../../fixtures/claude/" + name + ".ndjson", import.meta.url),
  );
  const records = loadTranscript(path);
  const prompts = records.flatMap((record) => {
    if (record.type !== "expect_outbound") return [];
    const frame = wireObject(record.frame);
    const text = wireString(wireObject(frame?.message)?.content);
    return frame?.type === "user" && text !== undefined ? [text] : [];
  });
  const metadata = records[0]?.type === "transcript_start" ? records[0].metadata : {};
  const ids = [
    ...(settings.controlIds ?? [
      metadata.synthetic === true ? "synthetic-initialize" : "probe-initialize",
    ]),
  ];
  let sequence = 0;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  function newProcess(options: SpawnCliOptions): CliProcess {
    expect(options.command).toBe(binary);
    expect(options.cwd).toBe(directory);
    expect(options.env).toEqual({
      PATH: directory,
      LANG: "en_US",
      CLAUDE_CODE_ENTRYPOINT: "chorus",
    });
    if (settings.argsFor !== undefined) {
      expect(options.args).toEqual(settings.argsFor(options.args));
    } else {
      expect(options.args).toEqual([
        ...STREAM_ARGS,
        "--model",
        settings.model ?? "haiku",
        ...(settings.extraArgv ?? ["--permission-mode", "default"]),
        "--forward-subagent-text",
      ]);
    }
    const launched = spawnCli({ ...options, ...fakeCliCommand(path) });
    processes.push(launched);
    if (name !== "malformed-line" && settings.beforeWrite === undefined) return launched;
    return {
      pid: launched.pid,
      exited: launched.exited,
      // The shared replayer JSON-encodes its records. This fixture uses a string for the raw line.
      lines: (async function* () {
        for await (const line of launched.lines)
          yield line === '"{invalid JSON"' ? "{invalid JSON" : line;
      })(),
      write: (line) => {
        settings.beforeWrite?.(line);
        launched.write(line);
      },
      closeStdin: () => launched.closeStdin(),
      stderrTail: () => launched.stderrTail(),
      terminate: (grace) => launched.terminate(grace),
    };
  }
  const deps: AdapterDeps = {
    dataDir: directory,
    env: {
      PATH: directory,
      LANG: "en_US",
      CLAUDECODE: "parent",
      claude_code_messaging_token: "secret",
      ELECTRON_RUN_AS_NODE: "1",
    },
    clock: () => NOW,
    newId: () => ids.shift() ?? "generated-" + ++sequence,
    spawn: vi.fn(newProcess),
    logger,
  };
  const adapter = createClaudeAdapter(profile(), deps, {
    interruptRequestTimeoutMs: settings.interruptRequestTimeoutMs,
    interruptResultTimeoutMs: settings.interruptResultTimeoutMs,
  });

  async function open(options: Partial<OpenSessionOptions> = {}): Promise<ProviderSession> {
    const session = await adapter.open({
      cwd: directory,
      model: { model: settings.model ?? "haiku" },
      mode: "ask",
      ...options,
    });
    sessions.push(session);
    return session;
  }

  async function send(session: ProviderSession, index = 0): Promise<void> {
    const text = prompts[index];
    if (text === undefined) throw new Error("Replay fixture has no prompt at index " + index);
    await session.startTurn({ text, attachments: [] });
  }

  return { adapter, deps, open, send, logger };
}

export async function verifyEvents(
  session: ProviderSession,
  turns: number,
  handle: (event: AdapterEvent) => Promise<unknown> | void = () => {},
  untilExit = false,
): Promise<AdapterEvent[]> {
  const actions: Promise<unknown>[] = [];
  let observerError: unknown;
  let observed = 0;
  const events = await collectEvents(
    session.events,
    (event) => {
      const action = handle(event);
      if (action !== undefined)
        actions.push(
          action.catch((error: unknown) => {
            observerError = error;
          }),
        );
      if (event.type === "turn.terminal") observed += 1;
      return !untilExit && observed === turns;
    },
    10_000,
  );
  await Promise.all(actions);
  if (observerError !== undefined) throw observerError;
  expect(sessionContractViolations(events, { turns })).toEqual([]);
  return events;
}

export function items(events: AdapterEvent[]) {
  return events.flatMap((event) => (event.type === "item.updated" ? [event.item] : []));
}
