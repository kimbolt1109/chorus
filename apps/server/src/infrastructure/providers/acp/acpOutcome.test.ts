import { FailureSchema, ProviderError, type Failure } from "@chorus/core";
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

  it("clamps a 10 KB unknown stopReason into Failure.code and Failure.message limits", () => {
    const huge = `Weird! Reason ${"A".repeat(10_240)}`;
    const outcome = outcomeForStopReason(huge);
    expect(outcome.status).toBe("failed");
    expect(outcome.failure?.class).toBe("unknown");
    expect(outcome.failure?.code).toBeDefined();
    expect(outcome.failure?.code?.length).toBeLessThanOrEqual(128);
    expect(outcome.failure?.code).toMatch(/^[a-z0-9_.-]+$/);
    expect(outcome.failure?.message.length).toBeLessThanOrEqual(4096);
    expect(FailureSchema.safeParse(outcome.failure).success).toBe(true);
  });

  it("omits Failure.code when an unknown stopReason has no allowed characters", () => {
    const outcome = outcomeForStopReason("!!! ???");
    expect(outcome.status).toBe("failed");
    expect(outcome.failure?.code).toBeUndefined();
    expect(FailureSchema.safeParse(outcome.failure).success).toBe(true);
  });

  it("treats RESOURCE_EXHAUSTED in stopReason or a refusal payload as usage_limit", () => {
    expect(outcomeForStopReason("RESOURCE_EXHAUSTED")).toMatchObject({
      status: "failed",
      failure: { class: "usage_limit", code: "resource_exhausted", retryable: true },
    });
    expect(
      outcomeForStopReason("refusal", { stopReason: "refusal", reason: "RESOURCE_EXHAUSTED" }),
    ).toMatchObject({
      status: "failed",
      failure: { class: "usage_limit", code: "refusal", retryable: true },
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

  it("ends interrupted even when the agent answers end_turn after cancel", () => {
    const plan = planFinish({ stopReason: "end_turn" }, { interrupted: true, reply: null });
    expect(plan).toEqual({
      outcome: { status: "interrupted" },
      settle: SETTLE_INTERRUPTED,
    });
    const withReply = planFinish(
      { stopReason: "end_turn" },
      { interrupted: true, reply: { failure: quotaFailure } },
    );
    expect(withReply).toEqual({
      outcome: { status: "interrupted" },
      settle: SETTLE_INTERRUPTED,
    });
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

  it("classifies a JSON-RPC error carrying RESOURCE_EXHAUSTED in message or data as usage_limit", () => {
    expect(
      failureForPromptError(new JsonRpcError(-32603, "429 RESOURCE_EXHAUSTED: quota exceeded")),
    ).toMatchObject({
      class: "usage_limit",
      code: "-32603",
      retryable: true,
    });
    expect(
      failureForPromptError(
        new JsonRpcError(-32603, "upstream limit hit", { status: "RESOURCE_EXHAUSTED" }),
      ),
    ).toMatchObject({
      class: "usage_limit",
      code: "-32603",
      retryable: true,
    });
  });

  it("calls any other JSON-RPC error a provider error and redacts its message", () => {
    const failure = failureForPromptError(new JsonRpcError(-32602, "bad token=abc123"));
    expect(failure).toMatchObject({ class: "provider_error", code: "-32602" });
    expect(failure.message).toBe("bad token=[redacted]");
  });

  it("reports the OpenCode free-tier refusal as an exhausted usage limit", () => {
    const message =
      "Internal error: Free usage limit reached. Connect a provider or switch models.";
    expect(failureForPromptError(new JsonRpcError(-32603, message))).toMatchObject({
      class: "usage_limit",
      message,
      retryable: true,
    });
  });

  it("reports an exhausted OpenCode token-plan quota as a retryable usage limit with its reset time", () => {
    const message =
      "Internal error: Your token-plan 1-month quota has been exhausted. The quota will reset at 12-21 16:00:00 UTC.";
    const failure = failureForPromptError(
      new JsonRpcError(-32603, message),
      new Date("2026-12-08T12:00:00.000Z"),
    );

    expect(failure).toMatchObject({
      class: "usage_limit",
      code: "-32603",
      retryable: true,
      resetsAt: "2026-12-21T16:00:00.000Z",
    });
  });

  it("rolls a reset time that already passed this year over to the next year", () => {
    const failure = failureForPromptError(
      new JsonRpcError(-32603, "Quota exhausted. It will reset at 03-01 00:00:00 UTC."),
      new Date("2026-12-08T12:00:00.000Z"),
    );

    expect(failure).toMatchObject({ class: "usage_limit", resetsAt: "2027-03-01T00:00:00.000Z" });
  });

  it("classifies an exhausted quota without a parsable reset time as usage_limit with no resetsAt", () => {
    const failure = failureForPromptError(
      new JsonRpcError(-32603, "You have exhausted your monthly quota."),
    );

    expect(failure).toMatchObject({ class: "usage_limit", retryable: true });
    expect(failure.resetsAt).toBeUndefined();
  });

  it("ignores an impossible reset date", () => {
    const failure = failureForPromptError(
      new JsonRpcError(-32603, "Quota has been exhausted. It will reset at 13-45 16:00:00 UTC."),
    );

    expect(failure.class).toBe("usage_limit");
    expect(failure.resetsAt).toBeUndefined();
  });

  it("does not call ordinary text that only mentions a quota a usage limit", () => {
    for (const message of [
      "Internal error: Your quota is 5000 tokens per month.",
      "Cannot read the quota page. The inode table is exhausted.",
      "Provider exhausted its retries",
    ]) {
      expect(failureForPromptError(new JsonRpcError(-32603, message)).class).toBe("provider_error");
    }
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
      inputTokens: 29015,
      outputTokens: 121,
      cachedInputTokens: 22965,
      contextTokens: 29136,
      contextWindow: 1_000_000,
    });
  });

  it("reports input tokens that include the cached reads, matching the agent's total", () => {
    const tokens = tokensFromResult(
      {
        stopReason: "end_turn",
        usage: { inputTokens: 100, outputTokens: 5, cachedReadTokens: 400 },
      },
      null,
    );

    expect(tokens).toEqual({ inputTokens: 500, outputTokens: 5, cachedInputTokens: 400 });
    expect(tokens?.inputTokens).toBeGreaterThanOrEqual(tokens?.cachedInputTokens ?? 0);
  });

  it("leaves input tokens alone and omits cached tokens when the agent reports no cache reads", () => {
    expect(
      tokensFromResult(
        { stopReason: "end_turn", usage: { inputTokens: 26612, outputTokens: 3 } },
        null,
      ),
    ).toEqual({ inputTokens: 26612, outputTokens: 3 });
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
