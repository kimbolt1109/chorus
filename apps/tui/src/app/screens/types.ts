import type { UrielClient } from "@/client/urielClient.js";
import type { Command, KeyStroke } from "@/app/keymap.js";
import type { AppState, FormFieldSpec, Modal, ScreenId, Toast } from "@/app/state.js";
import type { Theme } from "@/ui/theme.js";

import type { TextInput } from "@/ui/textInput.js";

export type { FormFieldSpec, ScreenId };

export interface ScreenHost {
  readonly client: UrielClient;
  state(): AppState;
  set(updater: (previous: AppState) => AppState): void;
  toast(kind: Toast["kind"], text: string): void;
  openThread(threadId: string): Promise<void>;
  openModal(modal: Modal): void;
  closeScreen(): void;
  /** Opens a text prompt whose answer is dispatched back to this screen. */
  prompt(title: string, label: string, command: string, initial?: string): void;
  /** Opens a multi-field form whose values are dispatched back to this screen. */
  form(title: string, fields: FormFieldSpec[], command: string): void;
  /** The workspace directory of the open thread, or the first project's. */
  workspace(): string | null;
  theme(): Theme;
  /** Edits text in the owner's editor; null when they made no change or the editor failed. */
  editText(title: string, initial: string): Promise<string | null>;
  /** Puts an edit that could not be saved into a file that stays, and returns its path. */
  keepEdit(title: string, text: string): string;
  /** Hands a URL to the operating system's browser. */
  openUrl(url: string): void;
  /** Asks the workbench to repaint, for a screen whose data changed without a state change. */
  repaint(): void;
  now(): number;
}

export interface Screen {
  readonly id: ScreenId;
  readonly title: string;
  /** One line of key hints, shown under the title. */
  readonly help: string;
  enter(): Promise<void>;
  leave(): void;
  view(width: number, height: number): string[];
  /** Handles a command the workbench did not consume. True means handled. */
  key(command: Command, key: KeyStroke): Promise<boolean>;
  /** Receives the answer of a prompt or form this screen opened. */
  submit?(command: string, value: string, values?: Readonly<Record<string, string>>): Promise<void>;
}

export type FormFieldKind = "text" | "choice" | "toggle" | "secret";

/** Small helper so screens can build a prompt modal without knowing the modal union. */
export function promptModal(title: string, label: string, command: string, initial = ""): Modal {
  return { kind: "prompt", title, label, command, value: createQuery(initial) };
}

/** Text inputs are immutable; this keeps the import in one place for screens. */
export function createQuery(text: string): TextInput {
  return { text, cursor: text.length, history: [], historyIndex: null, stash: "" };
}
