import type { RequestDecision, RequestState, RuntimeRequest } from "@chorus/core";

import { expandPastes } from "@/ui/paste.js";
import { insertText, isBlank, setText } from "@/ui/textInput.js";
import type { OutgoingMessage, PromptDraft } from "./promptDraft.js";
import { openRequest, type AppState, type PartAnswer } from "./state.js";

type QuestionPart = Extract<RuntimeRequest, { kind: "question" }>["questions"][number];

const NOTHING: PartAnswer = { picks: [], typed: "", pastes: [] };

const NO_ANSWER = "Press a number or type an answer first.";
const NOT_A_CHOICE = "Press the number of a choice. No other answer is taken here.";

export interface Questions {
  /** A number key: marks a choice, or takes the mark away where several can be chosen. */
  pick(number: number): void;
  /**
   * Text typed right after number keys can go on from them, as in "10" or "2 more": then their
   * marks go, and the numbers stand in the prompt with it. False when it does not.
   */
  goOnFromNumbers(text: string): boolean;
  /** Goes to the next part without an answer, or sends them all. */
  submit(): Promise<void>;
  /** Closes the question without an answer. */
  skip(): Promise<void>;
  move(step: 1 | -1): void;
  /** Takes the message out of the prompt until the question is closed, to make room for an answer. */
  setMessageAside(): void;
  /** Puts that message back. */
  returnMessage(): void;
  /** Puts it back alone when this question is no longer open: a half answer stays in the history. */
  close(requestId: string): void;
}

/** Number keys pressed one after the other with nothing written. */
interface PressedNumbers {
  /** As they were typed, with any spaces between them. */
  readonly typed: string;
  /** What was marked before the first of them. */
  readonly before: readonly string[];
  /** What the last of them left: when that is no longer there, something else came between. */
  readonly answers: AppState["answers"];
}

function startsChoice(part: QuestionPart, typed: string): boolean {
  const start = typed.trim().toLowerCase();
  return part.choices.some((choice) => choice.toLowerCase().startsWith(start));
}

/** Whether what is typed after numbers makes them the start of a text and not choices. */
function isTextAfterNumbers(part: QuestionPart, numbers: string, typed: string): boolean {
  if (startsChoice(part, `${numbers}${typed}`)) return true;
  // Where several can be chosen the marks are sent with the words, so a letter starts new words.
  return part.allowFreeText && !(part.multiSelect && /^\p{L}/u.test(typed));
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
  { picks, typed, pastes }: PartAnswer,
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
  let pressed: PressedNumbers | null = null;
  /** Questions with an answer on its way or taken: what is typed since is no part of it. */
  const answered = new Set<string>();

  function current() {
    const state = get();
    const request = openRequest(state);
    if (request === null || request.request.kind !== "question") return null;
    const parts = request.request.questions;
    const part = parts[state.questionIndex];
    if (part === undefined) return null;
    // The words in the prompt belong to the part on the screen, unless they were there before it.
    const known = state.answers[part.id] ?? NOTHING;
    const { draft, pastes } = state;
    const answer = state.isDraftMessage ? known : { ...known, typed: draft.text, pastes };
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
    const { typed, pastes } = answers[part.id] ?? NOTHING;
    set((previous) => ({
      ...previous,
      answers,
      questionIndex: at,
      ...(previous.isDraftMessage ? {} : { draft: setText(previous.draft, typed), pastes }),
    }));
  }

  /** Sends the decision and takes the words of the answer out of the prompt, until it is refused. */
  async function give(request: RequestState, decision: RequestDecision): Promise<void> {
    const { id } = request.request;
    if (answered.has(id)) return;
    answered.add(id);
    const written = get().isDraftMessage ? null : prompt.takeText();
    if (await deps.decide(request, decision)) return;
    answered.delete(id);
    // Another question can be open by now, and must not get these words. They are in the history.
    if (openRequest(get())?.request.id === id) written?.putBack();
  }

  function returnMessage(): void {
    if (aside.length === 0) return;
    const messages = aside;
    aside = [];
    for (const message of messages) message.putBack();
    set((previous) => ({ ...previous, isMessageAside: false }));
  }

  function numbersBefore({ answers, draft }: AppState): PressedNumbers | null {
    return pressed?.answers === answers && isBlank(draft) ? pressed : null;
  }

  function goOnFromNumbers(text: string): boolean {
    const open = current();
    if (open === null) return false;
    const { state, part, answer } = open;
    const numbers = numbersBefore(state);
    const typed = `${state.draft.text}${text}`;
    if (numbers === null || typed.trim() === "") return false;
    pressed = null;
    if (!isTextAfterNumbers(part, numbers.typed, typed)) return false;
    set((previous) => ({
      ...previous,
      answers: { ...previous.answers, [part.id]: { ...answer, picks: numbers.before } },
      draft: setText(previous.draft, `${numbers.typed}${typed}`),
    }));
    return true;
  }

  return {
    goOnFromNumbers,

    pick(number) {
      const open = current();
      if (open === null) return;
      const { part, answer } = open;
      const { draft, isDraftMessage } = open.state;
      const longer = insertText(draft, String(number));
      // Words typed where only the choices are an answer: a name such as "v1", or a slip.
      const isNaming = !isBlank(draft) && !isDraftMessage && !part.allowFreeText;
      if (isNaming && startsChoice(part, longer.text)) {
        set((previous) => ({ ...previous, draft: longer }));
        return;
      }
      const choice = part.choices[number - 1];
      if (choice === undefined) {
        if (!part.allowFreeText || isDraftMessage) return;
        if (goOnFromNumbers(String(number))) return;
        set((previous) => ({ ...previous, draft: longer }));
        return;
      }
      const others = answer.picks.filter((pick) => pick !== choice);
      const isMarked = others.length < answer.picks.length;
      const picks = !part.multiSelect ? [choice] : isMarked ? others : [...others, choice];
      const answers = { ...open.state.answers, [part.id]: { ...answer, picks } };
      if (isBlank(draft)) {
        const numbers = numbersBefore(open.state);
        pressed = {
          typed: `${numbers?.typed ?? ""}${draft.text}${number}`,
          before: numbers?.before ?? answer.picks,
          answers,
        };
      }
      const isEmptied = isBlank(draft) || isNaming;
      set((previous) => ({
        ...previous,
        answers,
        draft: isEmptied ? setText(draft, "") : draft,
      }));
    },

    async submit() {
      const open = current();
      if (open === null) return;
      const { state, request, parts, part, answers, answer } = open;
      const read = (candidate: QuestionPart) =>
        readAnswer(candidate, answers[candidate.id] ?? NOTHING);
      const given = readAnswer(part, answer);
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
      await give(request, {
        type: "answers",
        answers: Object.fromEntries(
          texts.map(([id, read]) => [id, "text" in read ? read.text : ""]),
        ),
      });
    },

    async skip() {
      const request = openRequest(get());
      if (request === null) return;
      await give(request, { type: "decline", note: "Skipped the question" });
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

    returnMessage,

    close(requestId) {
      const isHalfAnswer = !get().isDraftMessage && !answered.has(requestId);
      if (aside.length > 0 && isHalfAnswer) prompt.takeText();
      returnMessage();
      pressed = null;
    },
  };
}
