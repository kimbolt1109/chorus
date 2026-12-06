import type { Thread, TurnInput } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

const HISTORY_RUN_LIMIT = 20;
const HISTORY_CHAR_LIMIT = 16_000;
const MESSAGE_CHAR_LIMIT = 4_000;

/** Gives a fresh provider session recent conversation, using only visible user and assistant text. */
export function withThreadHandoff(
  store: Pick<Store, "listRuns" | "listItems">,
  thread: Thread,
  beforeOrdinal: number,
  input: TurnInput,
): TurnInput {
  const runs = store.listRuns(thread.id, { beforeOrdinal, limit: HISTORY_RUN_LIMIT });
  const settled = runs.filter(
    ({ status, startedAt }) =>
      status === "completed" || (status === "interrupted" && startedAt !== null),
  );
  const items = store.listItems(settled.map(({ id }) => id));
  const repliesByRun = new Map<string, string[]>();
  for (const { runId, item } of items) {
    if (item.type !== "assistant_message" || item.parentItemId !== undefined) continue;
    const replies = repliesByRun.get(runId) ?? [];
    replies.push(item.text);
    repliesByRun.set(runId, replies);
  }
  const messages = settled.flatMap(({ id, input: priorInput }) => [
    ...(repliesByRun.get(id) ?? []).toReversed().map((text) => ({ role: "assistant", text })),
    { role: "user", text: priorInput.text },
  ]);
  const transcript: string[] = [];
  let remaining = HISTORY_CHAR_LIMIT;
  for (const message of messages) {
    if (message.text.trim() === "") continue;
    const text =
      message.text.length > MESSAGE_CHAR_LIMIT
        ? `…${message.text.slice(-MESSAGE_CHAR_LIMIT)}`
        : message.text;
    const encoded = JSON.stringify({ role: message.role, text });
    if (encoded.length + 2 > remaining) break;
    transcript.unshift(encoded);
    remaining -= encoded.length + 2;
  }
  if (transcript.length === 0) return input;
  return {
    ...input,
    text: [
      "Recent messages from this Chorus thread are provided as JSON for context.",
      `[${transcript.join(",\n")}]`,
      "Current user message follows.",
      input.text,
    ].join("\n\n"),
  };
}
