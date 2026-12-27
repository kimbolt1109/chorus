import type { Modal } from "./state.js";

/**
 * What the owner reads when the server is gone for good: one this terminal had started has ended by
 * itself, or, with `next`, one it had joined was closed or sent it away. A new server gets another
 * address and another token, so there is nothing to reconnect to.
 */
export function serverLostNotice(reason: string, hasDraft: boolean, next?: string): Modal {
  const draftRows = hasDraft
    ? ["Your unsent message is not saved: press Esc and copy it before you quit."]
    : [];
  if (next !== undefined) {
    return {
      kind: "notice",
      title: "No longer connected to Uriel",
      rows: [reason, "", next, ...draftRows],
    };
  }
  const [ending = "", ...lastWords] = reason.split("\n");
  return {
    kind: "notice",
    title: "The Uriel server stopped",
    rows: [
      `It ended by itself (${ending}).`,
      ...lastWords,
      "",
      "Your threads are saved. Press Ctrl+C to quit, then run `uriel --continue` to go on.",
      ...draftRows,
    ],
  };
}
