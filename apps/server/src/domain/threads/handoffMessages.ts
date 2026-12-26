/** The most that the messages of a handoff take together, as JSON. */
export const HISTORY_CHAR_LIMIT = 16_000;

/** How much each kind of message may take, as shares of the room there is for all of them. */
function limitsFor(room: number) {
  return {
    message: Math.floor(room / 4),
    /** The first request usually states the task and its limits, so it may be longer than the rest. */
    first: Math.floor(room / 2),
    /** Held back for the user's earlier messages, so short limits survive long neighbours. */
    earlier: Math.floor(room / 16),
  };
}

/** What a message's JSON adds to its text when nothing in it has to be escaped. */
const JSON_OVERHEAD = 100;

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

/**
 * The message as JSON, its text cut to `limit` and then further until it fits in `room`; null when
 * nothing of it fits.
 */
function encode(message: HandoffMessage, limit: number, cut: Cut, room: number): string | null {
  const { role, text, note } = message;
  // JSON escapes can make it far longer than its text.
  for (let kept = limit; kept >= 2;) {
    const encoded = JSON.stringify({
      role,
      text: text.length > kept ? cut(text, kept) : text,
      note,
    });
    const over = encoded.length - room;
    if (over <= 0) return encoded;
    kept = Math.max(kept - over, Math.floor(kept / 2));
  }
  return null;
}

/**
 * The messages that fit, as JSON, oldest first. The first request, the user's newest message and
 * the last reply go in first, then the user's earlier messages, then the earlier replies.
 */
export function fitMessages(
  messages: readonly HandoffMessage[],
  room: number = HISTORY_CHAR_LIMIT,
): string[] {
  const limits = limitsFor(room);
  const newestFirst = messages.map((_, index) => index).reverse();
  const users = newestFirst.filter((index) => messages[index]!.role === "user");
  const replies = newestFirst.filter((index) => messages[index]!.role === "assistant");
  const first = users.pop();
  const [newest, ...earlier] = users;
  const [lastReply] = replies;
  const kept = new Map<number, string>();
  let remaining = room;
  const add = (index: number, encoded: string | null): boolean => {
    if (encoded === null || encoded.length + 2 > remaining) return false;
    kept.set(index, encoded);
    remaining -= encoded.length + 2;
    return true;
  };
  const later = (index: number) => encode(messages[index]!, limits.message, keepEnd, Infinity);
  const sizeOf = (index: number) => later(index)?.length ?? 0;
  const heldFor = (index: number | undefined) =>
    index === undefined ? 0 : Math.min(sizeOf(index), limits.message + JSON_OVERHEAD) + 2;
  let heldForEarlier = 0;
  for (const index of earlier) {
    const size = sizeOf(index) + 2;
    if (heldForEarlier + size > limits.earlier) break;
    heldForEarlier += size;
  }
  // Each of the three is cut only as far as it takes to leave the ones after it their room.
  const place = (index: number | undefined, limit: number, cut: Cut, space: number) => {
    if (index !== undefined) add(index, encode(messages[index]!, limit, cut, space - 2));
  };
  const beforeReply = () => remaining - heldFor(lastReply) - heldForEarlier;
  const beforeNewest = Math.min(room - limits.message, beforeReply() - heldFor(newest));
  place(first, limits.first, keepBothEnds, beforeNewest);
  place(newest, limits.message, keepEnd, beforeReply());
  place(lastReply, limits.message, keepEnd, remaining - heldForEarlier);
  // Each list stops at the first message that does not fit, so no older one jumps the queue.
  for (const list of [users, replies]) {
    for (const index of list) {
      if (!kept.has(index) && !add(index, later(index))) break;
    }
  }
  return [...kept.entries()].sort(([a], [b]) => a - b).map(([, encoded]) => encoded);
}
