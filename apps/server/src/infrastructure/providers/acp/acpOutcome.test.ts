import { ProviderError, type Failure } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import {
  SETTLE_COMPLETED,
  SETTLE_FAILED,
  SETTLE_INTERRUPTED,
  failureForPromptError,
  finishEvents,
  outcomeForStopReason,
  planFinish,
  tokensFromResult,
} from "@/infrastructure/providers/acp/acpOutcome.js";

const quotaFailure: Failure = { class: "usage_limit", message: "quota", retryable: true };

describe("outcomeForStopReason", () => {
  it("completes on end_turn and interrupts on cancelled", () => {
    expect(outcomeForStopReason("end_turn")).toEqual({ status: "completed" });
    expect(outcomeForStopReason("cancelled")).toEqual({ status: "interrupted" });
  });

  it.each([
    ["max_tokens", "provider_error"],
    ["max_turn_requests", "provider_error"],
    ["refusal", "provider_error"],
    ["something_new", "unknown"],
  ])("fails with the code %s as a %s failure", (stopReason, failureClass) => {
    const outcome = outcomeForStopReason(stopReason);
    expect(outcome.status).toBe("failed");
    expect(outcome.failure).toMatchObject({
      class: failureClass,
      code: stopReason,
      retryable: false,
    });
  });
});

describe("planFinish", () => {
  it("settles open items as completed after a normal end", () => {
    expect(planFinish({ stopReason: "end_turn" }, { interrupted: false, reply: null })).toEqual({
      outcome: { status: "completed" },
      settle: SETTLE_COMPLETED,
    });
  });

  it("interrupts open items after a cancel", () => {
    const plan = planFinish({ stopReason: "cancelled" }, { interrupted: true, reply: null });
    expect(plan.outcome.status).toBe("interrupted");
    expect(plan.settle).toBe(SETTLE_INTERRUPTED);
  });

  it("keeps a finished reply as completed when the turn failed after it", () => {
    const plan = planFinish({ stopReason: "max_tokens" }, { interrupted: false, reply: null });
    expect(plan.outcome.status).toBe("failed");
    expect(plan.settle).toEqual({ open: "failed", text: "completed" });
  });

  it("lets an in-band failure override end_turn", () => {
    const plan = planFinish(
      { stopReason: "end_turn" },
      { interrupted: false, reply: { failure: quotaFailure } },
    );
    expect(plan.outcome).toEqual({ status: "failed", failure: quotaFailure });
    expect(plan.settle).toBe(SETTLE_FAILED);
  });

  it("does not turn a confirmed user cancel into a failure", () => {
    const plan = planFinish(
      { stopReason: "cancelled" },
      { interrupted: true, reply: { failure: quotaFailure } },
    );
    expect(plan.outcome.status).toBe("interrupted");
  });
});

describe("failureForPromptError", () => {
  it("keeps the failure of a ProviderError", () => {
    const failure: Failure = { class: "transport_error", message: "gone", retryable: true };
    expect(failureForPromptError(new ProviderError(failure))).toBe(failure);
  });

  it("calls code -32000 and sign-in wording an auth failure", () => {
    expect(failureForPromptError(new JsonRpcError(-32000, "boom"))).toMatchObject({
      class: "auth",
      code: "-32000",
      retryable: false,
    });
    expect(
      failureForPromptError(new JsonRpcError(-32603, "No browser is available here")).class,
    ).toBe("auth");
  });

  it("calls any other JSON-RPC error a provider error and redacts its message", () => {
    const failure = failureForPromptError(new JsonRpcError(-32602, "bad token=abc123"));
    expect(failure).toMatchObject({ class: "provider_error", code: "-32602" });
    expect(failure.message).toBe("bad token=[redacted]");
  });

  it("describes a plain error as unknown", () => {
    expect(failureForPromptError(new Error("odd"))).toMatchObject({
      class: "unknown",
      message: "odd",
    });
    expect(failureForPromptError("text")).toMatchObject({ class: "unknown", message: "text" });
  });
});

describe("tokensFromResult", () => {
  it("is undefined when the agent reports no usage", () => {
    expect(tokensFromResult({ stopReason: "end_turn" }, null)).toBeUndefined();
  });

  it("maps usage, cached reads and the context window", () => {
    expect(
      tokensFromResult(
        {
          stopReason: "end_turn",
          usage: { inputTokens: 6050, outputTokens: 121, cachedReadTokens: 22965 },
        },
        { used: 29136, size: 1_000_000 },
      ),
    ).toEqual({
      inputTokens: 6050,
      outputTokens: 121,
      cachedInputTokens: 22965,
      contextTokens: 29136,
      contextWindow: 1_000_000,
    });
  });

  it("clamps missing, negative and fractional numbers to whole non-negative ones", () => {
    expect(
      tokensFromResult(
        { stopReason: "end_turn", usage: { inputTokens: -4, outputTokens: 7.9 } },
        {
          used: 5,
          size: 0,
        },
      ),
    ).toEqual({ inputTokens: 0, outputTokens: 7, contextTokens: 5 });
  });
});

describe("finishEvents", () => {
  const context = { profileId: "agy-main", readAt: "2026-12-05T20:00:00.000Z" };

  it("ends with the terminal event carrying the failure and tokens", () => {
    const tokens = { inputTokens: 5, outputTokens: 2 };
    const events = finishEvents(
      {
        outcome: { status: "failed", failure: quotaFailure },
        settle: SETTLE_FAILED,
        reusable: true,
        tokens,
      },
      context,
    );
    expect(events).toEqual([
      { type: "tokens.updated", tokens },
      {
        type: "turn.terminal",
        status: "failed",
        failure: quotaFailure,
        tokens,
        sessionReusable: true,
      },
    ]);
  });

  it("puts a reported quota window first, as a live event", () => {
    const window = {
      id: "gemini-reported",
      label: "Individual quota",
      usedPercent: 100,
      resetsAt: null,
      pool: "gemini",
    };
    const events = finishEvents(
      {
        outcome: { status: "failed", failure: quotaFailure },
        settle: SETTLE_FAILED,
        reusable: true,
        window,
      },
      context,
    );
    expect(events[0]).toEqual({
      type: "quota.updated",
      usage: {
        profileId: "agy-main",
        windows: [window],
        readAt: context.readAt,
        source: "live-event",
      },
    });
    expect(events).toHaveLength(2);
  });

  it("is just a terminal for a plain completed turn, and marks a dead session unusable", () => {
    expect(
      finishEvents(
        { outcome: { status: "interrupted" }, settle: SETTLE_INTERRUPTED, reusable: false },
        context,
      ),
    ).toEqual([{ type: "turn.terminal", status: "interrupted", sessionReusable: false }]);
  });
});
