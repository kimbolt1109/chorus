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
import { failureText, redactSecrets } from "@/infrastructure/providers/acp/redact.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

export interface TurnOutcome {
  status: "completed" | "interrupted" | "failed";
  failure?: Failure;
}

const AUTH_REQUIRED_CODE = -32000;
const AUTH_MESSAGE =
  /No browser is available here|sign[ -]?in|log[ -]?in|unauthori[sz]ed|authenticat/i;
const RESOURCE_EXHAUSTED = /\bRESOURCE_EXHAUSTED\b/i;
const FREE_USAGE_LIMIT_REACHED = /\bfree usage limit reached\b/i;
/** "quota has been exhausted" or "exhausted your quota", inside one sentence so plain quota talk never matches. */
const QUOTA_EXHAUSTED = /\bquota\b[^.\n]{0,60}\bexhausted\b|\bexhausted\b[^.\n]{0,60}\bquota\b/i;
/** "will reset at 12-21 16:00:00 UTC": month-day and a UTC time, no year. */
const QUOTA_RESET_AT = /\bwill reset at (\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))? UTC\b/i;
const RESET_LOOKAHEAD_YEARS = 5;
const FAILURE_CODE_MAX = 128;
const FAILURE_MESSAGE_MAX = 4096;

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

interface FinishPlan {
  outcome: TurnOutcome;
  settle: SettleStatus;
  window?: QuotaWindow | undefined;
}

/**
 * How a turn ends once session/prompt answered. If the user cancelled before the response arrived,
 * the turn always ends interrupted even when the agent answered `end_turn` (R7). Otherwise an
 * in-band failure found in the reply wins over the stop reason (agy says `end_turn` for quota).
 */
export function planFinish(
  result: PromptResult,
  context: { interrupted: boolean; reply: ReplyFailure | null },
): FinishPlan {
  if (context.interrupted) {
    return { outcome: { status: "interrupted" }, settle: SETTLE_INTERRUPTED };
  }
  if (context.reply !== null) {
    return {
      outcome: { status: "failed", failure: context.reply.failure },
      settle: SETTLE_FAILED,
      window: context.reply.window,
    };
  }
  const outcome = outcomeForStopReason(result.stopReason, result);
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
export function outcomeForStopReason(stopReason: string, payload?: PromptResult): TurnOutcome {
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
      if (payloadHasResourceExhausted(payload)) {
        return failed(
          "usage_limit",
          "The agent refused to continue because quota or resources are exhausted.",
          { code: "refusal", retryable: true },
        );
      }
      return failed("provider_error", "The agent refused to continue.", { code: "refusal" });
    default: {
      const redacted = redactSecrets(stopReason);
      const code = clampStopCode(redacted);
      const extra = code === undefined ? {} : { code };
      if (RESOURCE_EXHAUSTED.test(stopReason)) {
        return failed("usage_limit", clipMessage(`The agent stopped with "${redacted}".`), {
          ...extra,
          retryable: true,
        });
      }
      return failed(
        "unknown",
        clipMessage(`The agent ended the turn with an unknown stop reason "${redacted}".`),
        extra,
      );
    }
  }
}

/** Classifies the error response of a session/prompt request. */
export function failureForPromptError(error: unknown, now: Date = new Date()): Failure {
  if (error instanceof ProviderError) return error.failure;
  if (error instanceof JsonRpcError) {
    if (error.code === AUTH_REQUIRED_CODE || AUTH_MESSAGE.test(error.message)) {
      return {
        class: "auth",
        message: failureText(error.message),
        code: String(error.code),
        retryable: false,
      };
    }
    if (
      RESOURCE_EXHAUSTED.test(error.message) ||
      FREE_USAGE_LIMIT_REACHED.test(error.message) ||
      QUOTA_EXHAUSTED.test(error.message) ||
      valueHasResourceExhausted(error.data)
    ) {
      const resetsAt = quotaResetTime(error.message, now);
      return {
        class: "usage_limit",
        message: failureText(error.message),
        code: String(error.code),
        retryable: true,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      };
    }
    return {
      class: "provider_error",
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

/** The next UTC occurrence of the month-day time a quota message promises, or undefined. */
function quotaResetTime(message: string, now: Date): string | undefined {
  const match = QUOTA_RESET_AT.exec(message);
  if (match === null) return undefined;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const hour = Number(match[3]);
  const minute = Number(match[4]);
  const second = Number(match[5] ?? 0);
  for (let offset = 0; offset <= RESET_LOOKAHEAD_YEARS; offset += 1) {
    const candidate = new Date(
      Date.UTC(now.getUTCFullYear() + offset, month - 1, day, hour, minute, second),
    );
    const valid =
      candidate.getUTCMonth() === month - 1 &&
      candidate.getUTCDate() === day &&
      candidate.getUTCHours() === hour &&
      candidate.getUTCMinutes() === minute &&
      candidate.getUTCSeconds() === second;
    if (valid && candidate.getTime() > now.getTime()) return candidate.toISOString();
  }
  return undefined;
}

export function tokensFromResult(
  result: PromptResult,
  context: { used: number; size: number } | null,
): TokenUsage | undefined {
  const usage = result.usage;
  if (usage === undefined) return undefined;
  const cachedRead =
    usage.cachedReadTokens === undefined ? undefined : wholeNumber(usage.cachedReadTokens);
  const tokens: TokenUsage = {
    inputTokens: wholeNumber(usage.inputTokens) + (cachedRead ?? 0),
    outputTokens: wholeNumber(usage.outputTokens),
  };
  if (cachedRead !== undefined) tokens.cachedInputTokens = cachedRead;
  if (context !== null) {
    tokens.contextTokens = wholeNumber(context.used);
    if (context.size > 0) tokens.contextWindow = Math.trunc(context.size);
  }
  return tokens;
}

function failed(
  failureClass: Failure["class"],
  message: string,
  extra: { code?: string; retryable?: boolean } = {},
): TurnOutcome {
  const failure: Failure = {
    class: failureClass,
    message,
    retryable: extra.retryable ?? false,
  };
  if (extra.code !== undefined) failure.code = extra.code;
  return { status: "failed", failure };
}

function clampStopCode(redactedStopReason: string): string | undefined {
  const clean = redactedStopReason
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, FAILURE_CODE_MAX);
  return clean === "" ? undefined : clean;
}

function clipMessage(text: string): string {
  return text.length <= FAILURE_MESSAGE_MAX ? text : `${text.slice(0, FAILURE_MESSAGE_MAX - 1)}…`;
}

function payloadHasResourceExhausted(payload: PromptResult | undefined): boolean {
  if (payload === undefined) return false;
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "stopReason" || key === "usage") continue;
    extra[key] = value;
  }
  if (Object.keys(extra).length === 0) return false;
  return valueHasResourceExhausted(extra);
}

function valueHasResourceExhausted(value: unknown): boolean {
  if (typeof value === "string") return RESOURCE_EXHAUSTED.test(value);
  if (value === null || value === undefined || typeof value !== "object") return false;
  try {
    return RESOURCE_EXHAUSTED.test(JSON.stringify(value));
  } catch {
    return false;
  }
}

function wholeNumber(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) || value < 0 ? 0 : Math.trunc(value);
}
