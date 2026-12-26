import type { Run, Thread, TurnInput } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import { listAllRunsAscending } from "./threadRecovery.js";

/** Replies are read from this many of the newest turns only, so a long thread stays cheap. */
const REPLY_RUN_LIMIT = 20;
const HISTORY_CHAR_LIMIT = 16_000;
const MESSAGE_CHAR_LIMIT = 4_000;
/** The first request usually states the task and its limits, so it may be longer than the rest. */
const FIRST_CHAR_LIMIT = 8_000;

interface Message {
  role: "user" | "assistant";
  text: string;
}

function encodeLater({ role, text }: Message): string {
  const clipped = text.length > MESSAGE_CHAR_LIMIT ? `…${text.slice(-MESSAGE_CHAR_LIMIT)}` : text;
  return JSON.stringify({ role, text: clipped });
}

/** Cut from the middle, so what a long first request opens and closes with both stay. */
function encodeFirst({ role, text }: Message): string {
  // JSON escapes can make it far longer than its text, and a later message must still fit.
  for (let limit = FIRST_CHAR_LIMIT; ; limit = Math.floor(limit / 2)) {
    const half = Math.floor(limit / 2);
    const clipped = text.length > limit ? `${text.slice(0, half)}…${text.slice(-half)}` : text;
    const encoded = JSON.stringify({ role, text: clipped });
    if (encoded.length <= HISTORY_CHAR_LIMIT - MESSAGE_CHAR_LIMIT) return encoded;
  }
}

/**
 * The messages that fit, as JSON, oldest first. The first request, the user's newest message and
 * the last reply go in first, then the user's earlier messages, then the earlier replies.
 */
function fitMessages(messages: readonly Message[]): string[] {
  const newestFirst = messages.map((_, index) => index).reverse();
  const users = newestFirst.filter((index) => messages[index]!.role === "user");
  const replies = newestFirst.filter((index) => messages[index]!.role === "assistant");
  const first = users.pop();
  const kept = new Map<number, string>();
  let remaining = HISTORY_CHAR_LIMIT;
  const keep = (index: number | undefined, encode = encodeLater): boolean => {
    if (index === undefined) return false;
    const encoded = encode(messages[index]!);
    if (encoded.length + 2 > remaining) return false;
    kept.set(index, encoded);
    remaining -= encoded.length + 2;
    return true;
  };
  keep(first, encodeFirst);
  keep(users[0]);
  keep(replies[0]);
  // Each list stops at the first message that does not fit, so no older one jumps the queue.
  for (const list of [users, replies]) {
    for (const index of list) {
      if (!kept.has(index) && !keep(index)) break;
    }
  }
  return [...kept.entries()].sort(([a], [b]) => a - b).map(([, encoded]) => encoded);
}

function repliesByRun(store: Pick<Store, "listItems">, runs: readonly Run[]) {
  const replies = new Map<string, string[]>();
  for (const { runId, item } of store.listItems(runs.map(({ id }) => id))) {
    if (item.type !== "assistant_message" || item.parentItemId !== undefined) continue;
    const texts = replies.get(runId) ?? [];
    texts.push(item.text);
    replies.set(runId, texts);
  }
  return replies;
}

/** Gives a fresh provider session the conversation so far: visible user and assistant text only. */
export function withThreadHandoff(
  store: Pick<Store, "listRuns" | "listItems">,
  thread: Thread,
  beforeOrdinal: number,
  input: TurnInput,
): TurnInput {
  const settled = listAllRunsAscending(store, thread.id).filter(
    ({ ordinal, status, startedAt }) =>
      ordinal < beforeOrdinal &&
      (status === "completed" || (status === "interrupted" && startedAt !== null)),
  );
  const recent = settled.slice(-REPLY_RUN_LIMIT);
  const replies = repliesByRun(store, recent);
  const messages = settled
    .flatMap(({ id, input: sent }): Message[] => [
      { role: "user", text: sent.text },
      ...(replies.get(id) ?? []).map((text): Message => ({ role: "assistant", text })),
    ])
    .filter(({ text }) => text.trim() !== "");
  const transcript = fitMessages(messages);
  if (transcript.length === 0) return input;
  const partial = transcript.length < messages.length || recent.length < settled.length;
  return {
    ...input,
    text: [
      `Messages from this Chorus thread are provided as JSON for context, oldest first.${
        partial ? " Some messages are left out." : ""
      }`,
      `[${transcript.join(",\n")}]`,
      "Current user message follows.",
      input.text,
    ].join("\n\n"),
  };
}
