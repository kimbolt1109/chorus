import type { Notice, Toast } from "@/app/state.js";

import type { FormFieldSpec, ScreenHost, ScreenId } from "./types.js";

/** An Enter this soon after the dialog appeared was meant for what was there before. */
const GRACE_MS = 500;

export interface Confirmation {
  readonly title: string;
  readonly body: string;
  /** What Enter does, in a word or two. */
  readonly label: string;
  /** The name the dialog's answer comes back with. */
  readonly command: string;
  /** For a question the server is asked about first: said when the owner has gone on by then. */
  readonly later?: string;
  /** Acts on what was asked about: the selection can be on another row by then. */
  run(): Promise<void>;
}

export interface Answer {
  readonly text: string;
  /** What a form holds, by the key of its fields. */
  readonly values: Readonly<Record<string, string>>;
}

export interface Question {
  readonly title: string;
  readonly command: string;
  /** What it is about, such as one run: a refused answer is offered there again. */
  readonly about: string;
  /** Above the line to type in. */
  readonly label?: string;
  /** Asks with a form and not with one line. */
  readonly fields?: readonly FormFieldSpec[];
  /** Said before the reason of a refusal: "Not posted". */
  readonly refusal: string;
  /** Says where a refused answer is found again when it cannot be shown at once. */
  readonly later: string;
  /** Sends the answer for what was asked about. Throws when it is refused. */
  send(answer: Answer): Promise<void>;
}

export interface Dialogs {
  /** Asks before something that cannot be taken back. */
  confirm(question: Confirmation): void;
  /**
   * Shows what the server was asked for. When the owner has gone on by then, only `later` is said,
   * and the answer is false.
   */
  tell(notice: Notice, later: Omit<Toast, "at">): boolean;
  /** Asks for words or choices, starting with those that were refused here before. */
  ask(question: Question): void;
  /** Takes the answer of an open dialog. False when it was not one of these. */
  submit(
    command: string,
    value: string,
    values?: Readonly<Record<string, string>>,
  ): Promise<boolean>;
}

/** An answer the server refused, kept until it is sent again. */
interface Refused {
  readonly question: Question;
  readonly answer: Answer;
  readonly reason: string;
}

function hasWords({ fields }: Question, { text, values }: Answer): boolean {
  if (fields === undefined) return text.trim() !== "";
  return fields.some(({ key, kind }) => kind === "text" && (values[key] ?? "").trim() !== "");
}

/** The dialogs of one section, each with what its answer is for. */
export function createDialogs(
  host: Pick<ScreenHost, "openModal" | "now" | "prompt" | "form" | "toast" | "state">,
  section: ScreenId,
): Dialogs {
  let confirming: { readonly question: Confirmation; readonly at: number } | null = null;
  let asked: { readonly question: Question; readonly refused: Refused | null } | null = null;
  /** Oldest first. */
  let refusals: readonly Refused[] = [];

  function showConfirmation({ title, body, label, command }: Confirmation): void {
    host.openModal({ kind: "confirm", title, body, label, command, argument: null });
  }

  /** Whether a dialog can open now without taking the owner away from something else. */
  function hasRoom(): boolean {
    const { screen, modal } = host.state();
    return screen === section && modal === null;
  }

  function isTelling({ title }: Notice): boolean {
    const { modal } = host.state();
    return modal?.kind === "notice" && modal.title === title;
  }

  function isAsking({ command }: Confirmation): boolean {
    const { modal } = host.state();
    return modal?.kind === "confirm" && modal.command === command;
  }

  function show(question: Question, refused: Refused | null): void {
    asked = { question, refused };
    const { title, command, fields, label = "" } = question;
    if (fields === undefined) {
      const why = refused === null ? label : `${question.refusal}: ${refused.reason}`;
      host.prompt(title, why, command, refused?.answer.text ?? "");
      return;
    }
    const values = refused?.answer.values ?? {};
    host.form(
      title,
      fields.map((field) => ({ ...field, value: values[field.key] ?? field.value ?? "" })),
      command,
    );
  }

  async function send(
    { question, refused }: NonNullable<typeof asked>,
    answer: Answer,
  ): Promise<void> {
    refusals = refusals.filter((kept) => kept !== refused);
    const isWritten = hasWords(question, answer);
    if (!isWritten && question.fields === undefined) return;
    try {
      await question.send(answer);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (!isWritten) {
        host.toast("danger", reason);
        return;
      }
      const kept = { question, answer, reason };
      refusals = [...refusals, kept];
      if (!hasRoom()) {
        host.toast("danger", `${question.later}: ${reason}`);
        return;
      }
      if (question.fields !== undefined) host.toast("danger", `${question.refusal}: ${reason}`);
      show(question, kept);
    }
  }

  return {
    confirm(question) {
      const { later } = question;
      if (later !== undefined && !hasRoom() && !isAsking(question)) {
        host.toast("info", later);
        return;
      }
      confirming = { question, at: host.now() };
      showConfirmation(question);
    },

    tell(notice, later) {
      if (hasRoom() || isTelling(notice)) {
        host.openModal(notice);
        return true;
      }
      host.toast(later.kind, later.text);
      return false;
    },

    ask(question) {
      const { command, about } = question;
      const refused = refusals.find(
        (kept) => kept.question.command === command && kept.question.about === about,
      );
      show(question, refused ?? null);
    },

    async submit(command, value, values = {}) {
      if (confirming?.question.command === command) {
        const { question, at } = confirming;
        if (host.now() - at < GRACE_MS) {
          showConfirmation(question);
          return true;
        }
        confirming = null;
        await question.run();
        return true;
      }
      if (asked?.question.command !== command) return false;
      await send(asked, { text: value, values });
      return true;
    },
  };
}
