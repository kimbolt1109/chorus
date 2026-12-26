const HISTORY_CHAR_LIMIT = 16_000;
const MESSAGE_CHAR_LIMIT = 4_000;
/** The first request usually states the task and its limits, so it may be longer than the rest. */
const FIRST_CHAR_LIMIT = 8_000;
/** The JSON held back for the newest message and for the last reply, whatever escaping does. */
const NEWEST_JSON_LIMIT = MESSAGE_CHAR_LIMIT + 100;
/** The JSON held back for the user's earlier messages, so short limits survive long neighbours. */
const EARLIER_JSON_LIMIT = 1_000;

export interface HandoffMessage {
  role: "user" | "assistant";
  text: string;
  /** What became of the turn this request began, when it did not simply finish. */
  note?: string | undefined;
}

type Cut = (text: string, limit: number) => string;

const keepEnd: Cut = (text, limit) => `…${text.slice(-limit)}`;

/** Cut from the middle, so what a long first request opens and closes with both stay. */
const keepBothEnds: Cut = (text, limit) => {
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}…${text.slice(-half)}`;
};

/** The message as JSON, its text cut to `limit` and then further until it fits in `room`. */
function encode(message: HandoffMessage, limit: number, cut: Cut, room = Infinity): string {
  const { role, text, note } = message;
  // JSON escapes can make it far longer than its text.
  for (let kept = limit; ;) {
    const encoded = JSON.stringify({
      role,
      text: text.length > kept ? cut(text, kept) : text,
      note,
    });
    const over = encoded.length - room;
    if (over <= 0) return encoded;
    kept = Math.max(kept - over, Math.floor(kept / 2));
  }
}

/**
 * The messages that fit, as JSON, oldest first. The first request, the user's newest message and
 * the last reply go in first, then the user's earlier messages, then the earlier replies.
 */
export function fitMessages(messages: readonly HandoffMessage[]): string[] {
  const newestFirst = messages.map((_, index) => index).reverse();
  const users = newestFirst.filter((index) => messages[index]!.role === "user");
  const replies = newestFirst.filter((index) => messages[index]!.role === "assistant");
  const first = users.pop();
  const [newest, ...earlier] = users;
  const [lastReply] = replies;
  const kept = new Map<number, string>();
  let remaining = HISTORY_CHAR_LIMIT;
  const add = (index: number, encoded: string): boolean => {
    if (encoded.length + 2 > remaining) return false;
    kept.set(index, encoded);
    remaining -= encoded.length + 2;
    return true;
  };
  const later = (index: number) => encode(messages[index]!, MESSAGE_CHAR_LIMIT, keepEnd);
  const heldFor = (index: number | undefined) =>
    index === undefined ? 0 : Math.min(later(index).length, NEWEST_JSON_LIMIT) + 2;
  let heldForEarlier = 0;
  for (const index of earlier) {
    const size = later(index).length + 2;
    if (heldForEarlier + size > EARLIER_JSON_LIMIT) break;
    heldForEarlier += size;
  }
  // Each of the three is cut only as far as it takes to leave the ones after it their room.
  const place = (index: number | undefined, limit: number, cut: Cut, room: number) => {
    if (index !== undefined) add(index, encode(messages[index]!, limit, cut, room - 2));
  };
  const beforeReply = () => remaining - heldFor(lastReply) - heldForEarlier;
  const beforeNewest = Math.min(
    HISTORY_CHAR_LIMIT - MESSAGE_CHAR_LIMIT,
    beforeReply() - heldFor(newest),
  );
  place(first, FIRST_CHAR_LIMIT, keepBothEnds, beforeNewest);
  place(newest, MESSAGE_CHAR_LIMIT, keepEnd, beforeReply());
  place(lastReply, MESSAGE_CHAR_LIMIT, keepEnd, remaining - heldForEarlier);
  // Each list stops at the first message that does not fit, so no older one jumps the queue.
  for (const list of [users, replies]) {
    for (const index of list) {
      if (!kept.has(index) && !add(index, later(index))) break;
    }
  }
  return [...kept.entries()].sort(([a], [b]) => a - b).map(([, encoded]) => encoded);
}
