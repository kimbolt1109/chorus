import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  ValidationError,
  type ProviderSession,
} from "@chorus/core";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import type { AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  EventLog,
  agyProfile,
  agySpawn,
  createHarness,
  exitCodes,
  openOptions,
  promptTexts,
  withStdoutNoise,
  type Harness,
  type HarnessOptions,
} from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const harnesses: Harness[] = [];

function start(options: HarnessOptions): Harness {
  const harness = createHarness(options);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

const HYDROGEN = openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } });
const NEUTRAL = openOptions({ model: { model: "gemini-4-neon", effort: "high" } });

async function open(
  harness: Harness,
  options = HYDROGEN,
  timeouts: Partial<AcpTimeouts> = {},
): Promise<{ session: ProviderSession; log: EventLog }> {
  const session = await createAcpAdapter(agyProfile(), harness.deps, { timeouts }).open(options);
  return { session, log: new EventLog(session) };
}

const PONG = (): string => promptTexts("plain-prompt-and-config")[0] ?? "";

describe("a crash mid-turn", () => {
  it("fails the turn with the redacted stderr tail, marks the session unusable and ends events", async () => {
    const harness = start({ transcripts: ["crash-midturn"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    const terminal = await log.terminal();
    await log.ended;

    expect(terminal).toMatchObject({ status: "failed", sessionReusable: false });
    expect(terminal.failure).toMatchObject({ class: "transport_error", retryable: true });
    expect(terminal.failure?.message).toContain("exit code 3");
    expect(terminal.failure?.message).toContain("token=[redacted]");
    expect(terminal.failure?.message).not.toContain("abc123secret");
    expect(terminal.failure?.message.length).toBeLessThanOrEqual(4096);

    const statuses = log.of("session.updated").map((event) => event.status);
    expect(statuses.at(-1)).toBe("error");
    const kinds = log.events.map((event) => event.type);
    expect(kinds.indexOf("session.updated", kinds.indexOf("turn.started") + 1)).toBeLessThan(
      kinds.indexOf("turn.terminal"),
    );
    const message = log.items().find((item) => item.type === "assistant_message");
    expect(message).toMatchObject({ streaming: false, status: "failed" });
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
    await session.close();
  });

  it("rejects further turns once the session ended", async () => {
    const harness = start({ transcripts: ["crash-midturn"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    await log.ended;
    await expect(session.startTurn({ text: "again", attachments: [] })).rejects.toThrow(
      ConflictError,
    );
  });
});

describe("a startup failure", () => {
  it("rejects open with the redacted stderr and leaves no child process", async () => {
    const harness = start({ transcripts: ["startup-crash"], spawns: [agySpawn("strict")] });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const failure = await adapter.open(HYDROGEN).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderError);
    const { failure: detail } = failure as ProviderError;
    expect(detail.class).toBe("transport_error");
    expect(detail.message).toContain("api_key=[redacted]");
    expect(detail.message).not.toContain("sk-abcdef");
    expect((await harness.processes[0]?.exited)?.code).toBe(5);
  });

  it("rejects open when the agent exits right after answering session/new", async () => {
    const holdLineUntilExit = (proc: CliProcess, lineIndex: number): CliProcess => ({
      get pid() {
        return proc.pid;
      },
      get exited() {
        return proc.exited;
      },
      lines: (async function* () {
        let seen = 0;
        for await (const line of proc.lines) {
          seen += 1;
          if (seen === lineIndex) await proc.exited.catch(() => undefined);
          yield line;
        }
      })(),
      write: (line) => proc.write(line),
      closeStdin: () => proc.closeStdin(),
      stderrTail: () => proc.stderrTail(),
      terminate: (graceMs) => proc.terminate(graceMs),
    });

    const harness = start({
      transcripts: ["startup-exit-after-new"],
      spawns: [agySpawn("strict")],
      decorate: (proc) => holdLineUntilExit(proc, 2),
    });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const failure = await adapter.open(NEUTRAL).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderError);
    const { failure: detail } = failure as ProviderError;
    expect(detail.class).toBe("transport_error");
    expect(detail.message).toContain("died right after session/new");
    expect(detail.message).toContain("api_key=[redacted]");
    expect(detail.message).not.toContain("sk-abcdef");
    expect((await harness.processes[0]?.exited)?.code).toBe(5);
  });

  it("reports a sign-in prompt on stdout as an auth failure", async () => {
    const harness = start({
      transcripts: ["startup-crash"],
      spawns: [agySpawn("strict")],
      decorate: (proc) =>
        withStdoutNoise(proc, [
          "Open the following link to authenticate the ACP server: https://accounts.example/o?code=SECRET",
        ]),
    });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const failure = await adapter.open(HYDROGEN).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.class).toBe("auth");
    expect(JSON.stringify(harness.logs)).not.toContain("SECRET");
  });

  it("rejects when the executable cannot be started", async () => {
    const harness = start({ transcripts: [], spawns: [] });
    harness.deps.spawn = () => {
      throw new Error("spawn must not be reached");
    };
    const adapter = createAcpAdapter(agyProfile({ binaryPath: null }), {
      ...harness.deps,
      env: { PATH: "" },
    });
    await expect(adapter.open(HYDROGEN)).rejects.toThrow(/could not find the Antigravity/);
  });

  it("stops opening when the abort signal fires and kills the child", async () => {
    const harness = start({ transcripts: ["startup-stall"], spawns: [agySpawn("strict")] });
    const controller = new AbortController();
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const attempt = adapter.open({ ...HYDROGEN, signal: controller.signal });
    setTimeout(() => controller.abort(), 150);
    await expect(attempt).rejects.toThrow(/aborted/);
    expect((await harness.processes[0]?.exited)?.code).toBeDefined();
  });

  it("does not spawn when the signal is already aborted", async () => {
    const harness = start({ transcripts: ["startup-stall"], spawns: [] });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    await expect(adapter.open({ ...HYDROGEN, signal: AbortSignal.abort() })).rejects.toThrow(
      /aborted/,
    );
    expect(harness.spawned).toHaveLength(0);
  });
});

describe("a hung or unresponsive agent", () => {
  it("fails a prompt that gets no update for the idle timeout", async () => {
    const harness = start({ transcripts: ["unanswered-prompt"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness, HYDROGEN, { idleMs: 200, commandMs: 400 });
    await session.startTurn({ text: PONG(), attachments: [] });
    const terminal = await log.terminal();
    await log.ended;

    expect(terminal).toMatchObject({ status: "failed", sessionReusable: false });
    expect(terminal.failure).toMatchObject({ class: "transport_error" });
    expect(terminal.failure?.message).toContain("stopped answering");
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("ends an interrupted turn itself when the agent never answers session/cancel", async () => {
    const harness = start({ transcripts: ["unanswered-prompt"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness, HYDROGEN, { cancelGraceMs: 200 });
    await session.startTurn({ text: PONG(), attachments: [] });
    await log.waitFor((event) => event.type === "item.updated");
    await session.interrupt();
    const terminal = await log.terminal();
    await log.ended;

    expect(terminal).toMatchObject({ status: "interrupted", sessionReusable: false });
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("refuses a model the agent does not offer while a turn runs, and the turn is unaffected", async () => {
    const harness = start({ transcripts: ["unanswered-prompt"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    await expect(session.setModel({ model: "no-such-model" })).rejects.toThrow(ValidationError);
    expect(log.of("turn.terminal")).toEqual([]);
    await session.close();
    await log.ended;
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("refuses a second turn while one runs, and close settles the running turn", async () => {
    const harness = start({ transcripts: ["unanswered-prompt"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    await expect(session.startTurn({ text: "second", attachments: [] })).rejects.toThrow(
      ConflictError,
    );
    await session.close();
    await log.ended;

    expect(log.of("turn.terminal")).toEqual([
      { type: "turn.terminal", status: "interrupted", sessionReusable: false },
    ]);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });
});

describe("errors and noise from the agent", () => {
  it("classifies a JSON-RPC error on session/prompt as an auth failure and keeps the session", async () => {
    const harness = start({ transcripts: ["prompt-auth-error"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    const terminal = await log.terminal();

    expect(terminal).toMatchObject({ status: "failed", sessionReusable: true });
    expect(terminal.failure).toMatchObject({ class: "auth", code: "-32000", retryable: false });
    await session.close();
    await log.ended;
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("skips non-JSON stdout lines and non-object frames without disturbing the session", async () => {
    const harness = start({
      transcripts: ["noisy-handshake"],
      spawns: [agySpawn("strict")],
      decorate: (proc) =>
        withStdoutNoise(proc, [
          "Open the following link to authenticate the ACP server: https://accounts.example/o?code=SECRET",
          "not json at all",
          "",
        ]),
    });
    const { session, log } = await open(harness, NEUTRAL);
    expect(session.nativeSessionId()).toBe("d5e07d6e-76cc-4f22-9126-c4e558ca95ba");
    const skipped = harness.logs.filter((line) => line.message.includes("not a JSON-RPC frame"));
    expect(skipped.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(harness.logs)).not.toContain("SECRET");
    await session.close();
    await log.ended;
    expect(await exitCodes(harness)).toEqual([0]);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("answers a permission request that arrives with no turn open as cancelled", async () => {
    const harness = start({
      transcripts: ["late-permission-request"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(harness);
    await session.startTurn({ text: PONG(), attachments: [] });
    await log.terminal();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(log.of("request.opened")).toHaveLength(0);
    await session.close();
    await log.ended;
    expect(await exitCodes(harness)).toEqual([0]);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });
});

describe("capabilities guard the unsupported calls", () => {
  it("rejects steer and setMode with UnsupportedError on agy", async () => {
    const harness = start({ transcripts: ["init-session-new"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(harness, NEUTRAL);
    const input = { text: "x", attachments: [] };
    await expect(session.steer(input)).rejects.toThrow(UnsupportedError);
    await expect(session.setMode("full")).rejects.toThrow(UnsupportedError);
    expect(session.capabilities).toMatchObject({
      supportsSteer: false,
      supportsModeSwitch: false,
      supportsQuestions: false,
      hasBackgroundWork: false,
      permissionModes: ["ask", "edits", "auto", "full"],
    });
    await session.close();
    await log.ended;
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("rejects a permission mode agy does not enforce, before spawning", async () => {
    const harness = start({ transcripts: ["init-session-new"], spawns: [] });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    await expect(adapter.open({ ...NEUTRAL, mode: "plan" })).rejects.toThrow(/not supported/);
    expect(harness.spawned).toHaveLength(0);
  });
});
