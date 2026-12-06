import { ProviderError, type AdapterEvent } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import { genericFlavor, type AcpFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import { DEFAULT_TIMEOUTS, type AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import type { ActiveTurn } from "@/infrastructure/providers/acp/acpTurn.js";
import { TurnRunner } from "@/infrastructure/providers/acp/acpTurnRunner.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

interface Rig {
  runner: TurnRunner;
  events: AdapterEvent[];
  stats: { cancels: number; lost: number; failures: Array<[string, string, string]> };
  state: { ready: boolean };
}

const turns: ActiveTurn[] = [];
afterEach(() => {
  for (const turn of turns.splice(0)) {
    turn.guard.stop();
    if (turn.cancelTimer !== null) clearTimeout(turn.cancelTimer);
  }
});

function rig(
  overrides: { timeouts?: Partial<AcpTimeouts>; flavor?: AcpFlavor; model?: string | null } = {},
): Rig {
  const events: AdapterEvent[] = [];
  const state = { ready: true };
  const stats: Rig["stats"] = { cancels: 0, lost: 0, failures: [] };
  let next = 0;
  const desk = new ApprovalDesk({
    emit: (event) => events.push(event),
    newId: () => `req-${(next += 1)}`,
    clock: () => "2026-12-05T20:00:00.000Z",
  });
  const runner = new TurnRunner({
    profileId: "acp-main",
    deps: depsStub(),
    flavor: overrides.flavor ?? genericFlavor,
    timeouts: { ...DEFAULT_TIMEOUTS, ...overrides.timeouts },
    desk,
    emit: (event) => events.push(event),
    sendCancel: () => {
      stats.cancels += 1;
    },
    currentModel: () => overrides.model ?? null,
    isReady: () => state.ready,
    onTransportLost: () => {
      stats.lost += 1;
    },
    onSessionFailed: (summary, detail, status) => stats.failures.push([summary, detail, status]),
  });
  return { runner, events, stats, state };
}

function begin(test: Rig): ActiveTurn {
  const turn = test.runner.begin();
  turns.push(turn);
  return turn;
}

const kinds = (events: AdapterEvent[]) => events.map((event) => event.type);
const terminal = (events: AdapterEvent[]) => events.find((event) => event.type === "turn.terminal");

describe("TurnRunner.begin", () => {
  it("announces the turn and exposes it as the current one", () => {
    const test = rig();
    expect(test.runner.current).toBeNull();
    const turn = begin(test);
    expect(test.runner.current).toBe(turn);
    expect(test.events).toEqual([
      { type: "turn.started" },
      { type: "session.updated", status: "running" },
    ]);
  });
});

describe("TurnRunner.follow", () => {
  it("completes the turn when the prompt is answered end_turn", async () => {
    const test = rig();
    const turn = begin(test);
    test.runner.follow(turn, Promise.resolve({ stopReason: "end_turn" }));
    await Promise.resolve();

    expect(terminal(test.events)).toMatchObject({ status: "completed", sessionReusable: true });
    expect(test.events.at(-1)).toEqual({ type: "session.updated", status: "ready" });
    expect(test.runner.current).toBeNull();
    expect(sessionContractViolations(test.events, { turns: 1 })).toEqual([]);
  });

  it("does not announce ready for a session that is closing", async () => {
    const test = rig();
    test.state.ready = false;
    const turn = begin(test);
    test.runner.follow(turn, Promise.resolve({ stopReason: "end_turn" }));
    await Promise.resolve();
    expect(kinds(test.events).at(-1)).toBe("turn.terminal");
  });

  it("fails the turn, keeping the session, when the result cannot be read", async () => {
    const test = rig();
    const turn = begin(test);
    test.runner.follow(turn, Promise.resolve("nonsense"));
    await Promise.resolve();
    expect(terminal(test.events)).toMatchObject({
      status: "failed",
      sessionReusable: true,
      failure: { class: "provider_error" },
    });
  });

  it("fails the turn with the agent's error, keeping the session", async () => {
    const test = rig();
    const turn = begin(test);
    test.runner.follow(turn, Promise.reject(new JsonRpcError(-32000, "No browser is available")));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(terminal(test.events)).toMatchObject({
      status: "failed",
      sessionReusable: true,
      failure: { class: "auth", code: "-32000" },
    });
    expect(test.stats.lost).toBe(0);
  });

  it("hands a lost process to the session instead of ending the turn itself", async () => {
    const test = rig();
    const turn = begin(test);
    const closed = new ProviderError({
      class: "transport_error",
      message: "the process closed",
      retryable: true,
    });
    test.runner.follow(turn, Promise.reject(closed));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(test.stats.lost).toBe(1);
    expect(terminal(test.events)).toBeUndefined();
  });

  it("ignores an answer to a turn that already ended", async () => {
    const test = rig();
    const turn = begin(test);
    test.runner.abandon({ status: "interrupted" });
    const before = test.events.length;
    test.runner.follow(turn, Promise.resolve({ stopReason: "end_turn" }));
    await Promise.resolve();
    expect(test.events).toHaveLength(before);
  });

  it("judges the reply with the flavor, which can turn end_turn into a failure", async () => {
    const flavor: AcpFlavor = {
      ...genericFlavor,
      classifyReply: ({ model }) => ({
        failure: { class: "usage_limit", message: `quota on ${model ?? "?"}`, retryable: true },
      }),
    };
    const test = rig({ flavor, model: "gemini-4-neon" });
    const turn = begin(test);
    test.runner.follow(turn, Promise.resolve({ stopReason: "end_turn" }));
    await Promise.resolve();
    expect(terminal(test.events)).toMatchObject({
      status: "failed",
      failure: { class: "usage_limit", message: "quota on gemini-4-neon" },
    });
  });
});

describe("TurnRunner.interrupt", () => {
  it("asks the agent to cancel, answers open requests cancelled and waits for the prompt", async () => {
    const test = rig();
    const turn = begin(test);
    test.runner.interrupt();
    test.runner.interrupt();

    expect(test.stats.cancels).toBe(1);
    expect(turn.interrupted).toBe(true);
    expect(test.runner.current).toBe(turn);

    test.runner.follow(turn, Promise.resolve({ stopReason: "cancelled" }));
    await Promise.resolve();
    expect(terminal(test.events)).toMatchObject({ status: "interrupted", sessionReusable: true });
  });

  it("does nothing when no turn is running", () => {
    const test = rig();
    test.runner.interrupt();
    expect(test.stats.cancels).toBe(0);
    expect(test.events).toEqual([]);
  });

  it("gives up on an agent that never answers session/cancel", async () => {
    const test = rig({ timeouts: { cancelGraceMs: 20 } });
    begin(test);
    test.runner.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(test.stats.failures).toEqual([
      ["the agent did not answer session/cancel", "interrupt timed out", "interrupted"],
    ]);
  });
});

describe("TurnRunner idle guard", () => {
  it("tells the session when the agent stops answering", async () => {
    const test = rig({ timeouts: { idleMs: 20, commandMs: 20 } });
    begin(test);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(test.stats.cancels).toBe(1);
    expect(test.stats.failures).toEqual([
      ["the agent stopped answering", "no update for 0 s", "failed"],
    ]);
  });
});

describe("TurnRunner.endBeforePrompt", () => {
  it("ends an interrupted turn that never sent its prompt and keeps the session usable", () => {
    const test = rig();
    const turn = begin(test);
    test.runner.endBeforePrompt(turn);

    expect(terminal(test.events)).toMatchObject({ status: "interrupted", sessionReusable: true });
    expect(test.stats.cancels).toBe(0);
    expect(test.runner.current).toBeNull();
    expect(sessionContractViolations(test.events, { turns: 1 })).toEqual([]);
  });
});

describe("TurnRunner.abandon", () => {
  it("ends the running turn as failed, with the given failure, and marks the session unusable", () => {
    const test = rig();
    begin(test);
    const failure = { class: "transport_error", message: "gone", retryable: true } as const;
    test.runner.abandon({ status: "failed", failure });
    expect(terminal(test.events)).toMatchObject({
      status: "failed",
      sessionReusable: false,
      failure,
    });
    expect(kinds(test.events).at(-1)).toBe("turn.terminal");
  });

  it("ends the running turn as interrupted", () => {
    const test = rig();
    begin(test);
    test.runner.abandon({ status: "interrupted" });
    expect(terminal(test.events)).toMatchObject({ status: "interrupted", sessionReusable: false });
  });

  it("does nothing when no turn is running", () => {
    const test = rig();
    test.runner.abandon({ status: "interrupted" });
    expect(test.events).toEqual([]);
  });
});
