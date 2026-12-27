import type { RequestDecision, RequestState, RuntimeRequest } from "@chorus/core";

import { expandPastes, type PasteEntry } from "@/ui/paste.js";
import { insertText, setText } from "@/ui/textInput.js";
import type { OutgoingMessage, PromptDraft } from "./promptDraft.js";
import { openRequest, type AppState, type PartAnswer } from "./state.js";

type QuestionPart = Extract<RuntimeRequest, { kind: "question" }>["questions"][number];

const NOTHING: PartAnswer = { picks: [], typed: "" };

const NO_ANSWER = "Press a number or type an answer first.";
const NOT_A_CHOICE = "Press the number of a choice. No other answer is taken here.";

export interface Questions {
  /** A number key: marks a choice, or takes the mark away where several can be chosen. */
  pick(number: number): void;
  /** Goes to the next part without an answer, or sends them all. */
  submit(): Promise<void>;
  move(step: 1 | -1): void;
  /** Takes the message out of the prompt until the question is closed, to make room for an answer. */
  setMessageAside(): void;
  /** Puts that message back. */
  returnMessage(): void;
}

/** The choice a part's typed text names, by its number or by its words. */
function namedChoice(part: QuestionPart, typed: string): string | undefined {
  const byNumber = /^\d+$/.test(typed) ? part.choices[Number(typed) - 1] : undefined;
  const words = typed.toLowerCase();
  return byNumber ?? part.choices.find((choice) => choice.toLowerCase() === words);
}

/** The answer of one part as the agent gets it, or why there is none yet. */
function readAnswer(
  part: QuestionPart,
  { picks, typed }: PartAnswer,
  pastes: readonly PasteEntry[],
): { readonly text: string } | { readonly problem: string } {
  const words = expandPastes(typed, pastes).trim();
  const written = namedChoice(part, words) ?? words;
  if (written !== "" && !part.allowFreeText && !part.choices.includes(written)) {
    return { problem: NOT_A_CHOICE };
  }
  const only = written === "" ? picks : [written];
  const text = [...new Set(part.multiSelect ? [...picks, written] : only)]
    .filter((answer) => answer !== "")
    .join(", ");
  return text === "" ? { problem: NO_ANSWER } : { text };
}

/** Answers the question the open thread waits for, with the number keys and the prompt. */
export function createQuestions(deps: {
  readonly get: () => AppState;
  readonly set: (updater: (previous: AppState) => AppState) => void;
  readonly prompt: PromptDraft;
  readonly decide: (request: RequestState, decision: RequestDecision) => Promise<boolean>;
  readonly notify: (kind: "info", text: string) => void;
}): Questions {
  const { get, set, prompt } = deps;
  let aside: readonly OutgoingMessage[] = [];

  function current() {
    const state = get();
    const request = openRequest(state);
    if (request === null || request.request.kind !== "question") return null;
    const parts = request.request.questions;
    const part = parts[state.questionIndex];
    if (part === undefined) return null;
    // The words in the prompt belong to the part on the screen, unless they were there before it.
    const known = state.answers[part.id] ?? NOTHING;
    const answer = state.isDraftMessage ? known : { ...known, typed: state.draft.text };
    return {
      state,
      request,
      parts,
      part,
      answers: { ...state.answers, [part.id]: answer },
      answer,
    };
  }

  function show(at: number, answers: AppState["answers"], part: QuestionPart): void {
    set((previous) => ({
      ...previous,
      answers,
      questionIndex: at,
      draft: previous.isDraftMessage
        ? previous.draft
        : setText(previous.draft, answers[part.id]?.typed ?? ""),
    }));
  }

  return {
    pick(number) {
      const open = current();
      if (open === null) return;
      const { part, answer } = open;
      const choice = part.choices[number - 1];
      if (choice === undefined) {
        if (!part.allowFreeText || open.state.isDraftMessage) return;
        set((previous) => ({ ...previous, draft: insertText(previous.draft, String(number)) }));
        return;
      }
      const others = answer.picks.filter((pick) => pick !== choice);
      const isMarked = others.length < answer.picks.length;
      const picks = !part.multiSelect ? [choice] : isMarked ? others : [...others, choice];
      set((previous) => ({
        ...previous,
        answers: { ...previous.answers, [part.id]: { ...answer, picks } },
      }));
    },

    async submit() {
      const open = current();
      if (open === null) return;
      const { state, request, parts, part, answers, answer } = open;
      const read = (candidate: QuestionPart) =>
        readAnswer(candidate, answers[candidate.id] ?? NOTHING, state.pastes);
      const given = readAnswer(part, answer, state.pastes);
      if ("problem" in given) {
        deps.notify("info", given.problem);
        return;
      }
      const after = [
        ...parts.slice(state.questionIndex + 1),
        ...parts.slice(0, state.questionIndex),
      ];
      const next = after.find((candidate) => "problem" in read(candidate));
      if (next !== undefined) {
        show(parts.indexOf(next), answers, next);
        return;
      }
      const texts = parts.map((candidate) => [candidate.id, read(candidate)] as const);
      const written = state.isDraftMessage ? null : prompt.takeText();
      const isTaken = await deps.decide(request, {
        type: "answers",
        answers: Object.fromEntries(
          texts.map(([id, read]) => [id, "text" in read ? read.text : ""]),
        ),
      });
      if (!isTaken) written?.putBack();
    },

    move(step) {
      const open = current();
      if (open === null) return;
      const at = Math.max(0, Math.min(open.parts.length - 1, open.state.questionIndex + step));
      const part = open.parts[at];
      if (part !== undefined && part !== open.part) show(at, open.answers, part);
    },

    setMessageAside() {
      const message = prompt.take();
      if (message === null) return;
      aside = [...aside, message];
      set((previous) => ({ ...previous, isMessageAside: true }));
    },

    returnMessage() {
      if (aside.length === 0) return;
      const messages = aside;
      aside = [];
      for (const message of messages) message.putBack();
      set((previous) => ({ ...previous, isMessageAside: false }));
    },
  };
}
