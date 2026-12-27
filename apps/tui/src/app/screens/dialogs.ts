import type { ScreenHost } from "./types.js";

/** An Enter this soon after the dialog appeared was meant for what was there before. */
const GRACE_MS = 500;

export interface Confirmation {
  readonly title: string;
  readonly body: string;
  /** What Enter does, in a word or two. */
  readonly label: string;
  /** The name the dialog's answer comes back with. */
  readonly command: string;
  /** Acts on what was asked about: the selection can be on another row by then. */
  run(): Promise<void>;
}

export interface Dialogs {
  /** Asks before something that cannot be taken back. */
  confirm(question: Confirmation): void;
  /** Takes the answer of an open question. False when it was not one of these. */
  submit(command: string): Promise<boolean>;
}

/** The questions a section asks, each with what its answer is for. */
export function createDialogs(host: Pick<ScreenHost, "openModal" | "now">): Dialogs {
  let asked: { readonly question: Confirmation; readonly at: number } | null = null;

  function show({ title, body, label, command }: Confirmation): void {
    host.openModal({ kind: "confirm", title, body, label, command, argument: null });
  }

  return {
    confirm(question) {
      asked = { question, at: host.now() };
      show(question);
    },

    async submit(command) {
      if (asked === null || asked.question.command !== command) return false;
      const { question, at } = asked;
      if (host.now() - at < GRACE_MS) {
        show(question);
        return true;
      }
      asked = null;
      await question.run();
      return true;
    },
  };
}
