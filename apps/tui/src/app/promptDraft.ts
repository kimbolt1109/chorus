import { randomUUID } from "node:crypto";

import type { Attachment } from "@chorus/core";

import { expandPastes, imagePlaceholder, pastePlaceholder, type PasteEntry } from "@/ui/paste.js";
import { isBlank, submitDraft } from "@/ui/textInput.js";
import type { AppState, SentMessage } from "./state.js";

/** What stands in the prompt. The text names folded pastes and images by their chips. */
interface Written {
  readonly text: string;
  readonly pastes: readonly PasteEntry[];
  readonly attachments: readonly Attachment[];
}

/** A message on its way to the server, gone from the prompt. */
export interface OutgoingMessage extends SentMessage {
  readonly attachments: Attachment[];
  /** Puts it back in front of whatever was written since. */
  putBack(): void;
}

export interface PromptDraft {
  /** Takes the message out of the prompt. Null when nothing is written and no file attached. */
  take(): OutgoingMessage | null;
  /** Takes only the words, for an answer that cannot carry files. */
  takeText(): OutgoingMessage | null;
}

/** How many images are already attached; image placeholders are numbered positionally. */
export function countImages(attachments: readonly Attachment[]): number {
  return attachments.filter((attachment) => attachment.kind === "image").length;
}

function isSame(message: SentMessage, text: string, attachments: readonly Attachment[]): boolean {
  return (
    message.text === text &&
    message.attachments.length === attachments.length &&
    message.attachments.every(({ id }, index) => id === attachments[index]?.id)
  );
}

/** Once a message put back is erased, the same words typed again are another message. */
export function forgetErased(state: AppState): AppState {
  const { returnedMessages, draft, attachments } = state;
  if (returnedMessages.length === 0 || !isBlank(draft)) return state;
  const left = returnedMessages.filter(({ text }) => text === "" && attachments.length > 0);
  return left.length === returnedMessages.length ? state : { ...state, returnedMessages: left };
}

/** Two drafts as one, with the chips of the second numbered on from the first. */
function joinWritten(first: Written, second: Written): Written {
  const names = new Map<string, string>();
  let lastId = first.pastes.reduce((max, paste) => Math.max(max, paste.id), 0);
  const pastes = second.pastes.map((paste) => {
    lastId += 1;
    const placeholder = pastePlaceholder(lastId, paste.text);
    names.set(paste.placeholder, placeholder);
    return { ...paste, id: lastId, placeholder };
  });
  const shift = countImages(first.attachments);
  for (let index = 1; index <= countImages(second.attachments); index += 1) {
    names.set(imagePlaceholder(index), imagePlaceholder(index + shift));
  }
  const renamed = second.text.replace(/\[[^[\]\n]+\]/g, (chip) => names.get(chip) ?? chip);
  return {
    text: [first.text, renamed].filter((text) => text.trim() !== "").join("\n\n"),
    pastes: [...first.pastes, ...pastes],
    attachments: [...first.attachments, ...second.attachments],
  };
}

const NOTHING: Written = { text: "", pastes: [], attachments: [] };

/** The one way a message leaves the prompt and comes back to it. */
export function createPromptDraft(
  get: () => AppState,
  set: (updater: (previous: AppState) => AppState) => void,
): PromptDraft {
  let taken = 0;
  /** The last messages put back and what stood behind them, to keep several in order of sending. */
  let returned: {
    readonly messages: readonly { order: number; written: Written }[];
    readonly since: Written;
    readonly shown: Written;
  } | null = null;

  /** `known` are the messages that may stand in the prompt again. None for an answer. */
  function putBack(order: number, written: Written, known: readonly SentMessage[]): void {
    const { draft, pastes, attachments } = get();
    // While the history is browsed, the sentence being written waits in the stash.
    const isBrowsing = draft.historyIndex !== null;
    const now: Written = { text: isBrowsing ? draft.stash : draft.text, pastes, attachments };
    const isUntouched =
      returned !== null &&
      returned.shown.text === now.text &&
      returned.shown.attachments === attachments;
    const earlier = isUntouched && returned !== null ? returned : { messages: [], since: now };
    const messages = [...earlier.messages, { order, written }].sort((a, b) => a.order - b.order);
    const before = messages.reduce((all, message) => joinWritten(all, message.written), NOTHING);
    const shown = joinWritten(before, earlier.since);
    returned = { messages, since: earlier.since, shown };

    const isAtEnd = isBrowsing || now.text.trim() === "";
    const afterCaret = isAtEnd ? 0 : draft.text.length - draft.cursor;
    const cursor = shown.text.length - afterCaret;
    set((previous) => ({
      ...previous,
      draft: { ...previous.draft, text: shown.text, cursor, historyIndex: null, stash: "" },
      pastes: shown.pastes,
      attachments: shown.attachments,
      // A question that came meanwhile must not take a message for its answer.
      isDraftMessage: previous.isDraftMessage || known.length > 0,
      returnedMessages: [...previous.returnedMessages, ...known],
    }));
  }

  function takeWith(
    attachments: readonly Attachment[],
    isMessage: boolean,
  ): OutgoingMessage | null {
    const { draft, pastes, returnedMessages } = get();
    const text = expandPastes(draft.text, pastes).trim();
    if (text === "" && attachments.length === 0) return null;
    // The server may have a message that was put back already, and must not run it twice.
    const returned = returnedMessages.find((message) => isSame(message, text, attachments));
    const id = returned?.id ?? randomUUID();
    const written: Written = { text: draft.text.trim(), pastes, attachments };
    taken += 1;
    const order = taken;
    set((previous) => ({
      ...previous,
      draft: submitDraft(previous.draft).input,
      pastes: [],
      attachments: attachments.length === 0 ? previous.attachments : [],
      ...(isMessage ? { returnedMessages: [] } : {}),
    }));
    const others = returnedMessages.filter((message) => message !== returned);
    const known = isMessage ? [...others, { id, text, attachments }] : [];
    return {
      id,
      text,
      attachments: [...attachments],
      putBack: () => putBack(order, written, known),
    };
  }

  return { take: () => takeWith(get().attachments, true), takeText: () => takeWith([], false) };
}
