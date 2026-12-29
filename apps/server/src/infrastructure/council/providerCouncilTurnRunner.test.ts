import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  NotFoundError,
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type ModelRef,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderSession,
  type RequestDecision,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CouncilTurnRequest } from "@/domain/council/councilPorts.js";
import type { TurnIdleLimits } from "@/domain/providers/turnIdleGuard.js";
import { replayCapabilities } from "@/infrastructure/providers/replay/replayCapabilities.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import type { Logger } from "@/lib/logger.js";

import { depsStub } from "@tests/support/adapterDepsStub.js";
import { recordingLogger } from "@tests/support/loggers.js";

import { ProviderCouncilTurnRunner, type CouncilSessionInfo } from "./providerCouncilTurnRunner.js";

const PROFILE: ProviderProfile = {
  id: "replay-council",
  kind: "replay",
  label: "Replay council",
  binaryPath: null,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
};
const MODEL: ModelRef = { profileId: PROFILE.id, model: "replay-fast", effort: "high" };

function aRequest(overrides: Partial<CouncilTurnRequest> = {}): CouncilTurnRequest {
  return {
    councilId: "council-1",
    seatId: "seat-voice-a",
    role: "voice",
    projectId: "project-1",
    model: MODEL,
    prompt: "Question about caching",
    ...overrides,
  };
}

const ANSWER_SCENARIO: ReplayScenario = {
  id: "council-answer",
  title: "Council answer",
  match: "caching",
  steps: [
    { type: "text", text: "Keep the cache in memory." },
    { type: "tokens", inputTokens: 120, outputTokens: 30 },
  ],
};

const SILENT_LOGGER: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "chorus-council-runner-"));
});
afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

interface Spy {
  readonly opened: OpenSessionOptions[];
  readonly sessions: ProviderSession[];
}

/** Wraps an adapter so a test can see how each session was opened and whether it was closed. */
function spyOn(adapter: ProviderAdapter): { adapter: ProviderAdapter; spy: Spy } {
  const spy: Spy = { opened: [], sessions: [] };
  return {
    spy,
    adapter: {
      ...adapter,
      open: async (options) => {
        spy.opened.push(options);
        const session = await adapter.open(options);
        spy.sessions.push(session);
        return session;
      },
    },
  };
}

function runnerFor(
  adapter: ProviderAdapter,
  options: {
    onProviderSession?: (info: CouncilSessionInfo) => void;
    idleLimits?: () => TurnIdleLimits;
    logger?: Logger;
    startsLean?: () => boolean;
  } = {},
): ProviderCouncilTurnRunner {
  return new ProviderCouncilTurnRunner({
    providers: { getAdapter: () => adapter },
    resolveCwd: () => workspace,
    logger: SILENT_LOGGER,
    ...options,
  });
}

function replayRunner(scenarios: ReplayScenario[] = [ANSWER_SCENARIO]): {
  runner: ProviderCouncilTurnRunner;
  spy: Spy;
} {
  const { adapter, spy } = spyOn(
    createReplayAdapter(PROFILE, depsStub(), { stepDelayMs: 0, scenarios }),
  );
  return { runner: runnerFor(adapter), spy };
}

describe("ProviderCouncilTurnRunner with the replay adapter", () => {
  it("returns the final reply, the token counts and the provider session id", async () => {
    const { runner, spy } = replayRunner();

    const result = await runner.runTurn(aRequest());

    expect(result.rawText).toBe("Keep the cache in memory.");
    expect(result.inputTokens).toBe(120);
    expect(result.outputTokens).toBe(30);
    expect(result.threadId).toBe(spy.sessions[0]?.nativeSessionId());
    expect(result.threadId).not.toBeNull();
  });

  it("opens a Plan mode session on the seat's model in the resolved directory", async () => {
    const { runner, spy } = replayRunner();

    await runner.runTurn(aRequest());

    expect(spy.opened).toHaveLength(1);
    expect(spy.opened[0]).toMatchObject({
      cwd: workspace,
      mode: "plan",
      model: { model: "replay-fast", effort: "high" },
      disableMemory: true,
    });
    expect(spy.opened[0]?.resume).toBeUndefined();
  });

  it("starts lean while the switch is on, resumed sessions included, but for a device without write access", async () => {
    const { adapter, spy } = spyOn(
      createReplayAdapter(PROFILE, depsStub(), { stepDelayMs: 0, scenarios: [ANSWER_SCENARIO] }),
    );
    let lean = true;
    const runner = runnerFor(adapter, { startsLean: () => lean });

    await runner.runTurn(aRequest());
    await runner.runTurn(aRequest({ threadId: "native-seat-session" }));
    await runner.runTurn(aRequest({ withoutWriteAccess: true }));
    lean = false;
    await runner.runTurn(aRequest());

    const asked = (options: OpenSessionOptions) => [
      options.lean,
      options.keepUserSettings,
      options.keepGuardHooks,
      options.disableHooks,
    ];
    // The owner's settings stay: they hold the permission rules and the backend a seat must follow,
    // and with those rules come the hooks that limit them.
    expect(spy.opened.map(asked)).toEqual([
      [true, true, true, undefined],
      [true, true, true, undefined],
      [undefined, undefined, undefined, undefined],
      [undefined, undefined, undefined, undefined],
    ]);
  });

  it("asks for the directory of the request's project", async () => {
    const resolveCwd = vi.fn(() => workspace);
    const adapter = createReplayAdapter(PROFILE, depsStub(), {
      stepDelayMs: 0,
      scenarios: [ANSWER_SCENARIO],
    });
    const runner = new ProviderCouncilTurnRunner({
      providers: { getAdapter: () => adapter },
      resolveCwd,
      logger: SILENT_LOGGER,
    });

    await runner.runTurn(aRequest({ projectId: "project-9" }));
    await runner.runTurn(aRequest({ projectId: null }));

    expect(resolveCwd.mock.calls).toEqual([["project-9"], [null]]);
  });

  it("resumes the earlier provider session when the seat already has one", async () => {
    const { runner, spy } = replayRunner();

    const result = await runner.runTurn(aRequest({ threadId: "native-seat-session" }));

    expect(spy.opened[0]?.resume).toEqual({ nativeSessionId: "native-seat-session", fork: false });
    expect(result.threadId).toBe("native-seat-session");
  });

  it("closes the session after the turn", async () => {
    const { runner, spy } = replayRunner();
    await runner.runTurn(aRequest());

    const session = spy.sessions[0];
    if (session === undefined) throw new Error("no session was opened");
    // A closed replay session refuses further turns.
    await expect(session.startTurn({ text: "again", attachments: [] })).rejects.toThrow(/closed/);
  });

  it("never writes a file: a file change in Plan mode is declined", async () => {
    const { runner } = replayRunner([
      {
        id: "writer",
        title: "Writer",
        match: "caching",
        steps: [
          { type: "file_change", path: "should-not-exist.md", content: "# no\n" },
          { type: "text", text: "Answered without writing." },
        ],
      },
    ]);

    const result = await runner.runTurn(aRequest());

    expect(result.rawText).toBe("Answered without writing.");
    expect(existsSync(join(workspace, "should-not-exist.md"))).toBe(false);
  });

  it("rejects with the provider's failure when the turn fails", async () => {
    const { runner } = replayRunner([
      {
        id: "failing",
        title: "Failing",
        match: "caching",
        steps: [
          {
            type: "fail",
            failure: { class: "auth", message: "Please sign in again", retryable: false },
          },
        ],
      },
    ]);

    const error: unknown = await runner.runTurn(aRequest()).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).failure).toMatchObject({
      class: "auth",
      message: "Please sign in again",
    });
  });

  it("interrupts the running turn and rejects with an AbortError when the signal aborts", async () => {
    const adapter = createReplayAdapter(PROFILE, depsStub(), {
      stepDelayMs: 1,
      scenarios: [
        {
          id: "slow",
          title: "Slow",
          match: "caching",
          steps: [
            { type: "text", text: "Thinking." },
            { type: "delay", ms: 60_000 },
          ],
        },
      ],
    });
    const spied = spyOn(adapter);
    const runner = runnerFor(spied.adapter);
    const controller = new AbortController();
    const started = Date.now();

    const turn = runner.runTurn(aRequest({ signal: controller.signal }));
    const settled = turn.catch((caught: unknown) => caught);
    setTimeout(() => controller.abort(), 30);
    const error = await settled;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
    expect(Date.now() - started).toBeLessThan(10_000);
    const session = spied.spy.sessions[0];
    if (session === undefined) throw new Error("no session was opened");
    await expect(session.startTurn({ text: "again", attachments: [] })).rejects.toThrow(/closed/);
  });

  it("does not open a session when the signal is already aborted", async () => {
    const { runner, spy } = replayRunner();
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await runner
      .runTurn(aRequest({ signal: controller.signal }))
      .catch((caught: unknown) => caught);

    expect((error as Error).name).toBe("AbortError");
    expect(spy.opened).toEqual([]);
  });

  it("refuses a provider that cannot run in Plan mode and opens nothing", async () => {
    const replay = createReplayAdapter(PROFILE, depsStub(), { stepDelayMs: 0 });
    const noPlan: ProviderCapabilities = {
      ...replayCapabilities(),
      permissionModes: ["ask", "full"],
    };
    const { adapter, spy } = spyOn({ ...replay, capabilities: () => noPlan });

    await expect(runnerFor(adapter).runTurn(aRequest())).rejects.toBeInstanceOf(UnsupportedError);
    expect(spy.opened).toEqual([]);
  });
});

describe("ProviderCouncilTurnRunner.canResume", () => {
  const model: ModelRef = { profileId: PROFILE.id, model: "replay-fast" };

  it.each([true, false])("is %s when the provider says so", (supportsResume) => {
    const replay = createReplayAdapter(PROFILE, depsStub(), { stepDelayMs: 0 });
    const adapter = {
      ...replay,
      capabilities: () => ({ ...replayCapabilities(), supportsResume }),
    };

    expect(runnerFor(adapter).canResume(model)).toBe(supportsResume);
  });

  it("is false for a profile that is no longer there", () => {
    const runner = new ProviderCouncilTurnRunner({
      providers: {
        getAdapter: () => {
          throw new NotFoundError("Provider profile", "gone");
        },
      },
      resolveCwd: () => workspace,
      logger: SILENT_LOGGER,
    });

    expect(runner.canResume(model)).toBe(false);
  });
});

/** A hand-driven provider session: the test decides which events a turn produces. */
class FakeSession implements ProviderSession {
  readonly capabilities: ProviderCapabilities = replayCapabilities();
  readonly events: AsyncIterable<AdapterEvent>;
  readonly responses: Array<{ requestId: string; decision: RequestDecision }> = [];
  closeCalls = 0;
  private readonly queue = new AsyncQueue<AdapterEvent>();

  constructor(
    private readonly sessionId: string | null,
    private readonly onTurn: (queue: AsyncQueue<AdapterEvent>) => void,
    private readonly startFailure: Error | null = null,
  ) {
    this.events = this.queue;
  }

  nativeSessionId(): string | null {
    return this.sessionId;
  }
  async startTurn(): Promise<void> {
    if (this.startFailure !== null) throw this.startFailure;
    this.onTurn(this.queue);
  }
  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async respond(requestId: string, decision: RequestDecision): Promise<void> {
    this.responses.push({ requestId, decision });
  }
  async setModel(): Promise<void> {}
  async setMode(): Promise<void> {}
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.queue.end();
  }
}

function fakeAdapter(session: ProviderSession): ProviderAdapter {
  return {
    profile: PROFILE,
    capabilities: () => replayCapabilities(),
    probe: () => Promise.reject(new Error("not used")),
    readQuota: () => Promise.reject(new Error("not used")),
    open: async () => session,
  };
}

function assistant(id: string, text: string, parentItemId?: string): AdapterEvent {
  return {
    type: "item.updated",
    item: {
      id,
      type: "assistant_message",
      status: "completed",
      text,
      streaming: false,
      ...(parentItemId === undefined ? {} : { parentItemId }),
    },
  };
}

const COMPLETED: AdapterEvent = {
  type: "turn.terminal",
  status: "completed",
  sessionReusable: true,
};

describe("ProviderCouncilTurnRunner with a fake session", () => {
  it("answers with the last non-empty top-level reply and ignores subagent messages", async () => {
    const session = new FakeSession("native-1", (queue) => {
      queue.push(assistant("m1", "First draft."));
      queue.push(assistant("m2", "Final position."));
      queue.push(assistant("sub", "A subagent said this.", "tool-1"));
      queue.push(assistant("m3", ""));
      queue.push(COMPLETED);
    });

    const result = await runnerFor(fakeAdapter(session)).runTurn(aRequest());

    expect(result.rawText).toBe("Final position.");
    expect(result.threadId).toBe("native-1");
  });

  it("prefers the terminal event's tokens over the last running total", async () => {
    const session = new FakeSession(null, (queue) => {
      queue.push({ type: "tokens.updated", tokens: { inputTokens: 1, outputTokens: 1 } });
      queue.push(assistant("m1", "Done."));
      queue.push({
        type: "turn.terminal",
        status: "completed",
        tokens: { inputTokens: 500, outputTokens: 60 },
        sessionReusable: true,
      });
    });

    const result = await runnerFor(fakeAdapter(session)).runTurn(aRequest());

    expect(result).toEqual({
      rawText: "Done.",
      inputTokens: 500,
      outputTokens: 60,
      threadId: null,
    });
  });

  it("declines every approval the provider opens, so the turn can never block on a person", async () => {
    const session = new FakeSession("native-1", (queue) => {
      queue.push({
        type: "request.opened",
        request: {
          kind: "approval",
          id: "approval-1",
          subject: "command",
          title: "Run a command",
          detail: "rm -rf build",
          options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
          openedAt: "2026-12-09T10:00:00.000Z",
        },
      });
      queue.push(assistant("m1", "Answered without the command."));
      queue.push(COMPLETED);
    });

    await runnerFor(fakeAdapter(session)).runTurn(aRequest());

    expect(session.responses).toHaveLength(1);
    expect(session.responses[0]).toMatchObject({
      requestId: "approval-1",
      decision: { type: "decline" },
    });
  });

  it("fails with a retryable provider error when the session ends before the turn does", async () => {
    const session = new FakeSession("native-1", (queue) => {
      queue.push(assistant("m1", "Half an answ"));
      queue.end();
    });

    const error: unknown = await runnerFor(fakeAdapter(session))
      .runTurn(aRequest())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).failure.retryable).toBe(true);
    expect(session.closeCalls).toBeGreaterThan(0);
  });

  it.each<[string, AdapterEvent[]]>([
    ["says nothing", []],
    [
      "goes quiet after an approval it was refused",
      [
        {
          type: "request.opened",
          request: {
            kind: "question",
            id: "question-1",
            title: "Which?",
            questions: [],
            openedAt: "2026-12-09T10:00:00.000Z",
          },
        },
      ],
    ],
  ])("fails a member that %s, and closes its session", async (_what, events) => {
    const session = new FakeSession("native-1", (queue) => {
      for (const event of events) queue.push(event);
    });
    const idleLimits = () => ({ idleMs: 20, commandMs: 40 });

    const error: unknown = await runnerFor(fakeAdapter(session), { idleLimits })
      .runTurn(aRequest())
      .catch((caught: unknown) => caught);

    expect((error as ProviderError).failure.code).toBe("turn_idle_timeout");
    expect(session.closeCalls).toBeGreaterThan(0);
  });

  it("waits for a member whose CLI is still trying, and logs how long it was silent", async () => {
    vi.useFakeTimers();
    try {
      const { logger, entries } = recordingLogger();
      const minute = 60_000;
      const session = new FakeSession("native-1", (queue) => {
        setTimeout(() => queue.push({ type: "alive" }), 20 * minute);
        setTimeout(() => {
          queue.push(assistant("m1", "Late, but here."));
          queue.push(COMPLETED);
        }, 40 * minute);
      });
      const idleLimits = () => ({ idleMs: 30 * minute, commandMs: 120 * minute });

      const turn = runnerFor(fakeAdapter(session), { idleLimits, logger }).runTurn(aRequest());
      await vi.advanceTimersByTimeAsync(40 * minute);

      expect((await turn).rawText).toBe("Late, but here.");
      expect(entries).toContainEqual({
        level: "info",
        message: "council turn ended",
        fields: {
          councilId: "council-1",
          seatId: "seat-voice-a",
          profileId: PROFILE.id,
          longestSilenceMs: 40 * minute,
          stoppedForSilence: false,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails when the turn was interrupted without a cancel", async () => {
    const session = new FakeSession("native-1", (queue) => {
      queue.push({ type: "turn.terminal", status: "interrupted", sessionReusable: true });
    });

    await expect(runnerFor(fakeAdapter(session)).runTurn(aRequest())).rejects.toBeInstanceOf(
      ProviderError,
    );
  });

  it("closes the session and rethrows when the turn cannot start", async () => {
    const session = new FakeSession("native-1", () => undefined, new Error("CLI refused the turn"));

    await expect(runnerFor(fakeAdapter(session)).runTurn(aRequest())).rejects.toThrow(
      "CLI refused the turn",
    );
    expect(session.closeCalls).toBeGreaterThan(0);
  });

  it("reports the provider session once with its profile, council and seat", async () => {
    const reported: CouncilSessionInfo[] = [];
    const session = new FakeSession("native-1", (queue) => {
      queue.push({ type: "session.updated", status: "ready", nativeSessionId: "native-1" });
      queue.push(assistant("m1", "Done."));
      queue.push(COMPLETED);
    });

    await runnerFor(fakeAdapter(session), {
      onProviderSession: (info) => reported.push(info),
    }).runTurn(aRequest());

    expect(reported).toEqual([
      { councilId: "council-1", seatId: "seat-voice-a", profile: PROFILE, sessionId: "native-1" },
    ]);
  });

  it("keeps the turn going when reporting the provider session throws", async () => {
    const session = new FakeSession("native-1", (queue) => {
      queue.push(assistant("m1", "Done."));
      queue.push(COMPLETED);
    });

    const result = await runnerFor(fakeAdapter(session), {
      onProviderSession: () => {
        throw new Error("ledger is unavailable");
      },
    }).runTurn(aRequest());

    expect(result.rawText).toBe("Done.");
  });
});
