import type { Run, Thread, TurnInput, TurnItem } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import { quotedLength } from "@/lib/commandLine.js";
import { oneLine } from "@/lib/oneLine.js";

import { fitMessages, HISTORY_CHAR_LIMIT, type HandoffMessage } from "./handoffMessages.js";
import { HandoffState } from "./handoffState.js";
import { pastConversation } from "./pastConversation.js";
import { repeatsInput } from "./userMessages.js";

/** Replies are read from this many of the newest turns only, so a long thread stays cheap. */
const REPLY_RUN_LIMIT = 20;
/** Changed files are read from this many, so that the list goes further back than the talk. */
const STATE_RUN_LIMIT = 100;
const FAILURE_REASON_LIMIT = 300;
const ABOUT =
  "Messages from this Chorus thread are provided as JSON for context, oldest first, with the last reply to each.";
const LEFT_OUT =
  "Some messages are left out. If something you need is missing, ask the owner instead of guessing.";
const NO_ROOM =
  "Earlier messages of this thread did not fit next to this one. If something you need is missing, ask the owner instead of guessing.";
/** With less room than this for all messages together, a handoff says too little to be of use. */
const LEAST_HISTORY = 400;
const INHERITED_ELSEWHERE =
  "The turns before this thread was forked ran in another folder: the files of those turns are not in this folder.";

/**
 * What was said in a turn after the message that began it: every message the owner sent meanwhile,
 * and the last reply to each. The replies before that are narration between two steps of the work.
 */
function talkOf(run: Run, items: readonly TurnItem[]): HandoffMessage[] {
  const talk: HandoffMessage[] = [];
  for (const item of items) {
    if (item.type === "user_message" && !repeatsInput(run, item)) {
      talk.push({ role: "user", text: item.text });
    } else if (
      item.type === "assistant_message" &&
      item.parentItemId === undefined &&
      item.text.trim() !== ""
    ) {
      if (talk.at(-1)?.role === "assistant") talk.pop();
      talk.push({ role: "assistant", text: item.text });
    }
  }
  return talk;
}

/** What the next provider should know of a turn beyond its words, if anything. */
function noteOn(run: Run, isUndone: boolean): string | undefined {
  const ending = endingOf(run);
  const files = isUndone
    ? "The files were later put back to their state before this turn; commits were not undone."
    : ending === undefined || run.status === "running" || run.status === "waiting"
      ? undefined
      : "Its file changes may still be in the folder.";
  const note = [ending, files].filter((part) => part !== undefined).join(" ");
  return note === "" ? undefined : note;
}

function endingOf({ status, failure }: Run): string | undefined {
  if (status === "completed") return undefined;
  if (status === "running" || status === "waiting") return "This turn had not finished yet.";
  const reason = oneLine(failure?.message ?? "", FAILURE_REASON_LIMIT).replace(/[.!?]$/, "");
  return reason === ""
    ? "This turn was stopped before it finished."
    : `This turn ended early: ${reason}.`;
}

/** Whether `next` only tries again what `run` was asked and did not finish. */
function isRetry(run: Run, next: Run): boolean {
  const names = ({ input }: Run) => input.attachments.map(({ name }) => name).join("\n");
  return (
    (run.status === "failed" || run.status === "interrupted") &&
    run.input.text === next.input.text &&
    names(run) === names(next)
  );
}

/**
 * What was said in these turns, oldest first. A request that was tried again is asked once, unless
 * the files were put back in between: then the note on the first try is not true of the second.
 */
function messagesOf(
  runs: readonly Run[],
  talk: ReadonlyMap<string, readonly HandoffMessage[]>,
  undone: ReadonlySet<string>,
): HandoffMessage[] {
  const messages: HandoffMessage[] = [];
  let last: { run: Run; request: HandoffMessage } | null = null;
  for (const run of runs) {
    const isUndone = undone.has(run.id);
    const note = noteOn(run, isUndone);
    if (last !== null && isRetry(last.run, run) && undone.has(last.run.id) === isUndone) {
      last.request.note = note;
    } else {
      last = { run, request: { role: "user", text: run.input.text, note } };
      messages.push(last.request);
    }
    last.run = run;
    messages.push(...(talk.get(run.id) ?? []));
  }
  return messages.filter(({ text }) => text.trim() !== "");
}

export interface HandoffOptions {
  /** The folder the session works in; changed files are named from there on. */
  folder?: string | null;
  /** The most characters the whole message may have, counted as quoted on a command line. */
  textLimit?: number | undefined;
}

/**
 * Gives a fresh provider session the conversation so far, in the order it was said, and what its
 * messages do not show of the work: how it ended, what is open, what failed, what changed.
 * The new message itself is never cut; the conversation takes the room that is left.
 */
export function withThreadHandoff(
  store: Pick<Store, "getThread" | "listRuns" | "listItems" | "listItemsOfType">,
  thread: Thread,
  currentRunId: string,
  input: TurnInput,
  { folder = null, textLimit = Infinity }: HandoffOptions = {},
): TurnInput {
  const past = pastConversation(store, thread, currentRunId);
  const turns = [...past.inherited, ...past.own];
  const elsewhere = new Set(past.inheritedElsewhere ? past.inherited.map(({ id }) => id) : []);
  const state = new HandoffState(folder);
  const talk = new Map<string, HandoffMessage[]>();
  // One turn's items at a time: together, those of a long thread can take a lot of memory.
  for (const [age, run] of turns.slice(-STATE_RUN_LIMIT).toReversed().entries()) {
    const filesStand = !past.undone.has(run.id) && !elsewhere.has(run.id);
    if (age < REPLY_RUN_LIMIT) {
      const items = store.listItems([run.id]).map(({ item }) => item);
      talk.set(run.id, talkOf(run, items));
      state.read(run, items, filesStand);
    } else if (filesStand) {
      state.readFiles(store.listItemsOfType(run.id, "file_change"));
    }
  }
  const messages = messagesOf(turns, talk, past.undone);
  if (messages.length === 0) return input;
  const about = [ABOUT, ...(past.inheritedElsewhere ? [INHERITED_ELSEWHERE] : [])].join(" ");
  const work = state.describe();
  for (let room = HISTORY_CHAR_LIMIT; room >= LEAST_HISTORY;) {
    const transcript = fitMessages(messages, room);
    const isPartial = transcript.length < messages.length || turns.length > REPLY_RUN_LIMIT;
    const text = [
      about,
      `[${transcript.join(",\n")}]`,
      ...(work === null ? [] : [work]),
      ...(isPartial ? [LEFT_OUT] : []),
      "Current user message follows.",
      input.text,
    ].join("\n\n");
    const over = quotedLength(text) - textLimit;
    if (over <= 0) return { ...input, text };
    room = Math.min(room - over, Math.floor(room * 0.9));
  }
  const text = `${NO_ROOM}\n\n${input.text}`;
  return quotedLength(text) <= textLimit ? { ...input, text } : input;
}
