import type { Modal } from "./state.js";

/**
 * What the owner reads when the server this terminal started has ended by itself. A new server gets
 * another address and another token, so there is nothing to reconnect to.
 */
export function serverLostNotice(reason: string, hasDraft: boolean): Modal {
  const [ending = "", ...lastWords] = reason.split("\n");
  return {
    kind: "notice",
    title: "The Uriel server stopped",
    rows: [
      `It ended by itself (${ending}).`,
      ...lastWords,
      "",
      "Your threads are saved. Press Ctrl+C to quit, then run `uriel --continue` to go on.",
      ...(hasDraft
        ? ["Your unsent message is not saved: press Esc and copy it before you quit."]
        : []),
    ],
  };
}
