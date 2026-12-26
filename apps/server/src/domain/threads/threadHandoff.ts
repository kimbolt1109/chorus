import type { Run, Thread, TurnInput } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import { fitMessages, type HandoffMessage } from "./handoffMessages.js";
import { pastConversation } from "./pastConversation.js";
import { repeatsInput } from "./userMessages.js";

/** Replies are read from this many of the newest turns only, so a long thread stays cheap. */
const REPLY_RUN_LIMIT = 20;
const FAILURE_REASON_LIMIT = 300;
const INHERITED_ELSEWHERE =
  "The turns before this thread was forked ran in another folder: the files of those turns are not in this folder.";

/** What was said during each turn after the message that began it, in order. */
function talkByRun(store: Pick<Store, "listItems">, runs: readonly Run[]) {
  const talk = new Map<string, HandoffMessage[]>(runs.map(({ id }) => [id, []]));
  const byId = new Map(runs.map((run) => [run.id, run]));
  for (const { runId, item } of store.listItems([...byId.keys()])) {
    const run = byId.get(runId);
    if (run === undefined) continue;
    if (item.type === "assistant_message" && item.parentItemId === undefined) {
      talk.get(runId)?.push({ role: "assistant", text: item.text });
    } else if (item.type === "user_message" && !repeatsInput(run, item)) {
      talk.get(runId)?.push({ role: "user", text: item.text });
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
  const reason = failure?.message.replace(/[\s\p{Cc}]+/gu, " ").trim() ?? "";
  return reason === ""
    ? "This turn was stopped before it finished."
    : `This turn ended early: ${reason.slice(0, FAILURE_REASON_LIMIT)}`;
}

function isSameRequest(a: TurnInput, b: TurnInput): boolean {
  const names = (input: TurnInput) => input.attachments.map(({ name }) => name).join("\n");
  return a.text === b.text && names(a) === names(b);
}

/** What was said in these turns, oldest first. A request sent again right away is asked once. */
function messagesOf(
  runs: readonly Run[],
  talk: ReadonlyMap<string, readonly HandoffMessage[]>,
  undone: ReadonlySet<string>,
): HandoffMessage[] {
  const messages: HandoffMessage[] = [];
  let asked: { input: TurnInput; message: HandoffMessage } | null = null;
  for (const run of runs) {
    const { input } = run;
    const note = noteOn(run, undone.has(run.id));
    if (asked !== null && isSameRequest(asked.input, input)) {
      asked.message.note = note;
    } else if (input.text.trim() !== "") {
      asked = { input, message: { role: "user", text: input.text, note } };
      messages.push(asked.message);
    }
    messages.push(...(talk.get(run.id) ?? []));
  }
  return messages.filter(({ text }) => text.trim() !== "");
}

/** Gives a fresh provider session the conversation so far: visible user and assistant text only. */
export function withThreadHandoff(
  store: Pick<Store, "getThread" | "listRuns" | "listItems">,
  thread: Thread,
  beforeOrdinal: number,
  input: TurnInput,
): TurnInput {
  const { inherited, own, inheritedElsewhere, undone } = pastConversation(
    store,
    thread,
    beforeOrdinal,
  );
  const settled = [...inherited, ...own];
  const recent = settled.slice(-REPLY_RUN_LIMIT);
  const messages = messagesOf(settled, talkByRun(store, recent), undone);
  const transcript = fitMessages(messages);
  if (transcript.length === 0) return input;
  const partial = transcript.length < messages.length || recent.length < settled.length;
  const about = [
    "Messages from this Chorus thread are provided as JSON for context, oldest first.",
    ...(inheritedElsewhere ? [INHERITED_ELSEWHERE] : []),
    ...(partial ? ["Some messages are left out."] : []),
  ];
  return {
    ...input,
    text: [
      about.join(" "),
      `[${transcript.join(",\n")}]`,
      "Current user message follows.",
      input.text,
    ].join("\n\n"),
  };
}
