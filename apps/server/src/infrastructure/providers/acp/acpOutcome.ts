import {
  ProviderError,
  type AdapterEvent,
  type Failure,
  type QuotaWindow,
  type TokenUsage,
} from "@chorus/core";

import type { ReplyFailure } from "@/infrastructure/providers/acp/acpFlavor.js";
import type { PromptResult } from "@/infrastructure/providers/acp/acpMessages.js";
import type { SettleStatus } from "@/infrastructure/providers/acp/acpTurn.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

export interface TurnOutcome {
  status: "completed" | "interrupted" | "failed";
  failure?: Failure;
}

const AUTH_REQUIRED_CODE = -32000;
const AUTH_MESSAGE =
  /No browser is available here|sign[ -]?in|log[ -]?in|unauthori[sz]ed|authenticat/i;

export const SETTLE_COMPLETED: SettleStatus = { open: "completed", text: "completed" };
export const SETTLE_INTERRUPTED: SettleStatus = { open: "interrupted", text: "interrupted" };
export const SETTLE_FAILED: SettleStatus = { open: "failed", text: "failed" };
const SETTLE_FAILED_AFTER_REPLY: SettleStatus = { open: "failed", text: "completed" };

/** Everything a turn needs to end: how, how its open items settle, and what to report. */
export interface TurnFinish {
  outcome: TurnOutcome;
  settle: SettleStatus;
  /** False when the native session cannot take another turn. */
  reusable: boolean;
  tokens?: TokenUsage | undefined;
  window?: QuotaWindow | undefined;
}

export interface FinishPlan {
  outcome: TurnOutcome;
  settle: SettleStatus;
  window?: QuotaWindow | undefined;
}

/**
 * How a turn ends once session/prompt answered. `reply` is the agent's in-band failure, if the
 * flavor found one in the reply text; it wins over the stop reason (agy says `end_turn` for a
 * quota error) unless the user cancelled and the agent confirmed.
 */
export function planFinish(
  result: PromptResult,
  context: { interrupted: boolean; reply: ReplyFailure | null },
): FinishPlan {
  const cancelled = context.interrupted && result.stopReason === "cancelled";
  if (context.reply !== null && !cancelled) {
    return {
      outcome: { status: "failed", failure: context.reply.failure },
      settle: SETTLE_FAILED,
      window: context.reply.window,
    };
  }
  const outcome = outcomeForStopReason(result.stopReason);
  if (outcome.status === "interrupted") return { outcome, settle: SETTLE_INTERRUPTED };
  if (outcome.status === "failed") return { outcome, settle: SETTLE_FAILED_AFTER_REPLY };
  return { outcome, settle: SETTLE_COMPLETED };
}

/** The events that close a turn, in order: quota, tokens, then the terminal. */
export function finishEvents(
  finish: TurnFinish,
  context: { profileId: string; readAt: string },
): AdapterEvent[] {
  const events: AdapterEvent[] = [];
  if (finish.window !== undefined) {
    events.push({
      type: "quota.updated",
      usage: {
        profileId: context.profileId,
        windows: [finish.window],
        readAt: context.readAt,
        source: "live-event",
      },
    });
  }
  if (finish.tokens !== undefined) events.push({ type: "tokens.updated", tokens: finish.tokens });
  const terminal: Extract<AdapterEvent, { type: "turn.terminal" }> = {
    type: "turn.terminal",
    status: finish.outcome.status,
    sessionReusable: finish.reusable,
  };
  if (finish.outcome.failure !== undefined) terminal.failure = finish.outcome.failure;
  if (finish.tokens !== undefined) terminal.tokens = finish.tokens;
  events.push(terminal);
  return events;
}

/** Maps the stop reason of a finished session/prompt (ACP: end_turn, max_tokens, ...). */
export function outcomeForStopReason(stopReason: string): TurnOutcome {
  switch (stopReason) {
    case "end_turn":
      return { status: "completed" };
    case "cancelled":
      return { status: "interrupted" };
    case "max_tokens":
      return failed("provider_error", "The agent stopped because it reached its token limit.", {
        code: "max_tokens",
      });
    case "max_turn_requests":
      return failed(
        "provider_error",
        "The agent stopped because it reached its limit of model requests for one turn.",
        { code: "max_turn_requests" },
      );
    case "refusal":
      return failed("provider_error", "The agent refused to continue.", { code: "refusal" });
    default:
      return failed(
        "unknown",
        `The agent ended the turn with an unknown stop reason "${stopReason}".`,
        {
          code: stopReason,
        },
      );
  }
}

/** Classifies the error response of a session/prompt request. */
export function failureForPromptError(error: unknown): Failure {
  if (error instanceof ProviderError) return error.failure;
  if (error instanceof JsonRpcError) {
    const isAuth = error.code === AUTH_REQUIRED_CODE || AUTH_MESSAGE.test(error.message);
    return {
      class: isAuth ? "auth" : "provider_error",
      message: failureText(error.message),
      code: String(error.code),
      retryable: false,
    };
  }
  return {
    class: "unknown",
    message: failureText(error instanceof Error ? error.message : String(error)),
    retryable: false,
  };
}

export function tokensFromResult(
  result: PromptResult,
  context: { used: number; size: number } | null,
): TokenUsage | undefined {
  const usage = result.usage;
  if (usage === undefined) return undefined;
  const tokens: TokenUsage = {
    inputTokens: wholeNumber(usage.inputTokens),
    outputTokens: wholeNumber(usage.outputTokens),
  };
  if (usage.cachedReadTokens !== undefined)
    tokens.cachedInputTokens = wholeNumber(usage.cachedReadTokens);
  if (context !== null) {
    tokens.contextTokens = wholeNumber(context.used);
    if (context.size > 0) tokens.contextWindow = Math.trunc(context.size);
  }
  return tokens;
}

function failed(
  failureClass: Failure["class"],
  message: string,
  extra: { code?: string } = {},
): TurnOutcome {
  const failure: Failure = { class: failureClass, message, retryable: false };
  if (extra.code !== undefined) failure.code = extra.code;
  return { status: "failed", failure };
}

function wholeNumber(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) || value < 0 ? 0 : Math.trunc(value);
}
