import type { AdapterEvent } from "@chorus/core";

import { LOST_SESSION_CODE } from "@/domain/providers/lostSession.js";

/** A session that was put to rest and is coming back for a message. */
export interface SessionReopening {
  runId: string;
  tool: string;
  /** False when the tool no longer had the session, so a new one was told the conversation. */
  resumed: boolean;
  /** From the message being sent to the turn being handed to the tool. */
  startedMs: number | null;
}

export type ReopeningTimes = Omit<SessionReopening, "runId"> & {
  /** From the message being sent to the first sign of the turn from the tool itself. */
  answeredMs: number;
};

/**
 * What to follow for a session just opened, or null when it was not at rest. A session the tool had
 * lost is opened twice for one message, which is still one reopening.
 */
export function reopeningOf(
  before: { isAtRest: boolean; reopening: SessionReopening | null },
  opened: Omit<SessionReopening, "startedMs">,
): SessionReopening | null {
  const earlier = before.reopening?.runId === opened.runId ? before.reopening : null;
  if (!before.isAtRest && earlier === null) return null;
  return { ...opened, startedMs: earlier?.startedMs ?? null };
}

/**
 * Follows a reopened session until the tool first answers, and returns the times then. Most tools
 * are said to have started a turn as soon as they are handed one, so both times are kept.
 */
export function followReopening(
  reopening: SessionReopening,
  event: AdapterEvent,
  sinceSentMs: number,
): ReopeningTimes | null {
  if (event.type === "turn.started") {
    reopening.startedMs ??= sinceSentMs;
    return null;
  }
  if (!isAnswer(event)) return null;
  const { tool, resumed, startedMs } = reopening;
  return { tool, resumed, startedMs, answeredMs: sinceSentMs };
}

function isAnswer(event: AdapterEvent): boolean {
  switch (event.type) {
    case "item.updated":
      return event.item.type !== "user_message";
    case "output.delta":
    case "request.opened":
      return true;
    case "turn.terminal":
      // The message is about to be sent again, to a new session.
      return event.failure?.code !== LOST_SESSION_CODE;
    default:
      return false;
  }
}
