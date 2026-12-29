import {
  clampPermissionMode,
  type PermissionMode,
  type RequestState,
  type Thread,
  type TurnItem,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

/*
 * What a paired device without write access may ask of an agent: only what changes nothing until
 * somebody who may write approves it. Uriel holds its own part of that, the mode and the grants
 * given here. Allow rules saved in the CLI's own settings still apply in ask mode.
 */

const HIGHEST_RESTRICTED_MODE: PermissionMode = "ask";

/** The owner's hooks may be what stops an agent, and only those that can stop a tool have to stay. */
export const LIGHT_REFUSAL = "drive a light thread, which runs without the owner's hooks";

export function isAskModeOrLower(mode: PermissionMode): boolean {
  return clampPermissionMode(mode, HIGHEST_RESTRICTED_MODE) === mode;
}

/** What driving this thread's agent takes that such a device lacks, or null. */
export function threadRefusal(thread: Thread): string | null {
  // A team agent is refused in any mode: its team tools start workers that may write.
  if (thread.team !== null) return "drive a team agent";
  return isAskModeOrLower(thread.mode) ? null : "drive an agent above ask mode";
}

/**
 * What sending that agent words takes that such a device lacks, or null. An "always allow" can
 * stay in the live session, so a thread that was ever given one is refused. So is a thread with an
 * answer that cannot be read, as it may be one: only in a transaction does the list throw then.
 */
export function instructionRefusal(
  store: Pick<Store, "getThread" | "transaction">,
  threadId: string,
): string | null {
  const thread = store.getThread(threadId);
  // An unknown thread is the service's to report.
  if (thread === null) return null;
  const refusal = threadRefusal(thread) ?? (thread.light === true ? LIGHT_REFUSAL : null);
  if (refusal !== null) return refusal;
  try {
    return store
      .transaction((tx) => tx.listRequests(threadId, { status: "answered" }))
      .some(isStandingGrant)
      ? "drive an agent that was told to always allow something"
      : null;
  } catch {
    return "drive an agent whose earlier answers cannot be read";
  }
}

/** Says in the thread why a turn that such a device sent went nowhere. */
export function unsentNotice(runId: string, refusal: string): TurnItem {
  return {
    id: `unsent-${runId}`,
    type: "notice",
    status: "completed",
    level: "warning",
    text:
      "Not sent: this message came from a paired device without filesystem:write permission, " +
      `which cannot ${refusal}.`,
  };
}

/** Whether the owner's answer allowed something for more than this once. */
export function isStandingGrant({ request, decision }: RequestState): boolean {
  if (request.kind !== "approval" || decision?.type !== "option") return false;
  return request.options.some(
    (option) => option.id === decision.optionId && option.kind === "allow_always",
  );
}
