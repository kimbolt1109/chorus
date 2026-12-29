import type { Focus, Modal } from "./state.js";

export interface KeyStroke {
  readonly name?: string;
  readonly sequence?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

export type EditOp =
  | "backspace"
  | "delete"
  | "left"
  | "right"
  | "wordLeft"
  | "wordRight"
  | "lineStart"
  | "lineEnd"
  | "up"
  | "down"
  | "wordDelete"
  | "killStart"
  | "killEnd"
  | "newline"
  | "clear";

export type DockAction =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always"
  | "decline"
  | "submit"
  | "skip"
  /** Puts the message in the prompt aside, to answer a question. */
  | "aside"
  | "next"
  | "prev"
  | { readonly kind: "digit"; readonly value: number };

export type ModalAction =
  | "cancel"
  | "accept"
  | "next"
  | "prev"
  | "pageUp"
  | "pageDown"
  | "top"
  | "bottom"
  | "toggle"
  | "back";

export type Command =
  | { readonly kind: "quit" }
  | { readonly kind: "toggleHelp" }
  | { readonly kind: "toggleSidebar" }
  | { readonly kind: "sections" }
  | { readonly kind: "sessions" }
  | { readonly kind: "find" }
  | { readonly kind: "closeScreen" }
  | { readonly kind: "focus"; readonly delta: 1 | -1 }
  | { readonly kind: "palette" }
  | { readonly kind: "models" }
  | { readonly kind: "newThread" }
  | { readonly kind: "move"; readonly delta: number }
  | { readonly kind: "open" }
  | { readonly kind: "scroll"; readonly delta: number }
  | { readonly kind: "scrollBottom" }
  | { readonly kind: "interrupt" }
  | { readonly kind: "send"; readonly delivery: "queue" | "steer" }
  | { readonly kind: "cycleMode" }
  | { readonly kind: "expand" }
  | { readonly kind: "expandAll" }
  | { readonly kind: "dock"; readonly action: DockAction }
  | { readonly kind: "edit"; readonly op: EditOp }
  | { readonly kind: "pasteClipboard" }
  | { readonly kind: "insert"; readonly text: string }
  | { readonly kind: "modal"; readonly action: ModalAction }
  | { readonly kind: "ignore" };

export interface KeyContext {
  readonly modal: Modal | null;
  /** What kind of request sits in the dock, or null when nothing waits. */
  readonly dockKind: "approval" | "question" | null;
  readonly focus: Focus;
  /** True while a full-screen section (teams, usage, settings…) owns the body. */
  readonly screen: boolean;
  readonly busy: boolean;
  readonly draftEmpty: boolean;
  /** True while the prompt holds words the owner is writing, so letters must stay letters. */
  readonly typing?: boolean;
  /** True while those words were there before the question that waits. */
  readonly isDraftMessage?: boolean;
  /** True where no words of the owner are an answer, so a number key chooses also after some. */
  readonly takesOnlyChoices?: boolean;
  /** How many parts the waiting question has; Tab goes between them. */
  readonly questionParts?: number;
}

function name(key: KeyStroke): string {
  return (key.name ?? "").toLowerCase();
}

/** Printable text, ignoring the control chords that terminals also report as characters. */
function printable(key: KeyStroke): string | null {
  if (key.ctrl === true || key.meta === true) return null;
  const sequence = key.sequence ?? "";
  if (sequence === "") return null;
  if (sequence === "\r" || sequence === "\n" || sequence === "\t" || sequence === "\x7f")
    return null;
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x1f]$/.test(sequence)) return null;
  return sequence;
}

/** True when the open dialog has a text field under the caret. */
function modalTakesText(modal: Modal): boolean {
  switch (modal.kind) {
    case "palette":
    case "models":
    case "resume":
    case "find":
    case "prompt":
      return true;
    case "form": {
      const kind = modal.fields[modal.index]?.kind;
      return kind === "text" || kind === "secret";
    }
    default:
      return false;
  }
}

const MODAL_CHORDS: Record<string, EditOp> = {
  w: "wordDelete",
  u: "killStart",
  a: "lineStart",
  e: "lineEnd",
};

function modalAction(key: KeyStroke, modal: Modal): Command {
  const keyName = name(key);
  const takesText = modalTakesText(modal);
  if (keyName === "escape") return { kind: "modal", action: "cancel" };
  if (keyName === "return" || keyName === "enter") return { kind: "modal", action: "accept" };
  if (keyName === "up") return { kind: "modal", action: "prev" };
  if (keyName === "down") return { kind: "modal", action: "next" };
  if (keyName === "tab") return { kind: "modal", action: key.shift === true ? "back" : "next" };
  if (keyName === "pageup") return { kind: "modal", action: "pageUp" };
  if (keyName === "pagedown") return { kind: "modal", action: "pageDown" };
  if (keyName === "left" || keyName === "right") return { kind: "edit", op: keyName };
  if (takesText) {
    const chord = key.ctrl === true ? MODAL_CHORDS[keyName] : undefined;
    if (chord !== undefined) return { kind: "edit", op: chord };
    const edit = EDIT_KEYS[keyName];
    if (edit !== undefined && key.ctrl !== true) return { kind: "edit", op: edit };
  } else {
    // Enter confirms, so letters after the question are a sentence that must not end in a yes.
    if (modal.kind === "confirm" && printable(key) !== null) {
      return { kind: "modal", action: "cancel" };
    }
    if (keyName === "home") return { kind: "modal", action: "top" };
    if (keyName === "end") return { kind: "modal", action: "bottom" };
    if (key.sequence === " ") return { kind: "modal", action: "toggle" };
    if (keyName === "j") return { kind: "modal", action: "next" };
    if (keyName === "k") return { kind: "modal", action: "prev" };
  }
  const text = printable(key);
  if (text !== null) return { kind: "insert", text };
  return { kind: "ignore" };
}

function dockKey(key: KeyStroke, kind: "approval" | "question"): Command | null {
  const keyName = name(key);
  if (key.ctrl === true || key.meta === true) return null;

  if (kind === "approval") {
    switch (keyName) {
      case "y":
        return { kind: "dock", action: "allow_once" };
      case "a":
        return { kind: "dock", action: "allow_always" };
      case "n":
        return key.shift === true
          ? { kind: "dock", action: "reject_always" }
          : { kind: "dock", action: "reject_once" };
      case "left":
        return { kind: "dock", action: "prev" };
      case "right":
        return { kind: "dock", action: "next" };
      case "escape":
        return { kind: "dock", action: "decline" };
      case "return":
      case "enter":
        return { kind: "dock", action: "submit" };
      default:
        return null;
    }
  }

  switch (keyName) {
    case "escape":
      return { kind: "dock", action: "skip" };
    case "return":
    case "enter":
      return { kind: "dock", action: "submit" };
    default:
      break;
  }
  if (/^[1-9]$/.test(keyName)) {
    return { kind: "dock", action: { kind: "digit", value: Number(keyName) } };
  }
  return null;
}

const EDIT_KEYS: Record<string, EditOp> = {
  backspace: "backspace",
  delete: "delete",
  left: "left",
  right: "right",
  up: "up",
  down: "down",
  home: "lineStart",
  end: "lineEnd",
};

/**
 * Turns a key press into a command. Modal and dock keys are resolved first, then the global
 * chords, then the region that holds focus. Anything printable falls through to the composer.
 */
export function resolveKey(stroke: KeyStroke, context: KeyContext): Command {
  const keyName = name(stroke);
  // Node reports a lone Esc as if Alt were held.
  const key = keyName === "escape" ? { ...stroke, meta: false } : stroke;

  if (key.ctrl === true && (keyName === "c" || keyName === "q")) return { kind: "quit" };

  if (context.modal !== null) return modalAction(key, context.modal);

  if (key.ctrl === true) {
    switch (keyName) {
      case "k":
        return { kind: "palette" };
      case "p":
        return { kind: "models" };
      case "b":
        return { kind: "toggleSidebar" };
      case "n":
        return { kind: "newThread" };
      case "o":
        return { kind: "sessions" };
      case "t":
        return { kind: "cycleMode" };
      case "s":
        return { kind: "interrupt" };
      case "g":
        return { kind: "sections" };
      case "f":
        return { kind: "find" };
      case "w":
        return { kind: "edit", op: "wordDelete" };
      case "u":
        return { kind: "edit", op: "killStart" };
      case "a":
        return { kind: "edit", op: "lineStart" };
      case "e":
        return { kind: "edit", op: "lineEnd" };
      case "j":
        return { kind: "edit", op: "newline" };
      case "v":
        return { kind: "pasteClipboard" };
      case "return":
      case "enter":
        return { kind: "send", delivery: "steer" };
      default:
        return { kind: "ignore" };
    }
  }

  if (key.meta === true) {
    switch (keyName) {
      case "m":
        return { kind: "cycleMode" };
      case "v":
        return { kind: "pasteClipboard" };
      case "b":
        return { kind: "edit", op: "wordLeft" };
      case "f":
        return { kind: "edit", op: "wordRight" };
      default:
        return { kind: "ignore" };
    }
  }

  const typing = context.typing === true;
  const isMessage = typing && context.isDraftMessage === true;
  const isAnswering = context.dockKind === "question" && context.focus === "composer";
  if (keyName === "tab" && isAnswering && !context.screen) {
    if (isMessage) return { kind: "dock", action: "aside" };
    if ((context.questionParts ?? 1) > 1) {
      return { kind: "dock", action: key.shift === true ? "prev" : "next" };
    }
  }
  if (keyName === "tab") return { kind: "focus", delta: key.shift === true ? -1 : 1 };
  if (keyName === "f1") return { kind: "toggleHelp" };
  // `?` opens help wherever it cannot be typed as text.
  if (key.sequence === "?" && (context.focus !== "composer" || context.draftEmpty)) {
    return { kind: "toggleHelp" };
  }

  // A section owns j/k, Enter and Esc; every printable key is a section action.
  if (context.screen) {
    if (keyName === "escape") return { kind: "closeScreen" };
    if (keyName === "j" || keyName === "down") return { kind: "move", delta: 1 };
    if (keyName === "k" || keyName === "up") return { kind: "move", delta: -1 };
    if (keyName === "pagedown") return { kind: "move", delta: 10 };
    if (keyName === "pageup") return { kind: "move", delta: -10 };
    if (keyName === "return" || keyName === "enter") return { kind: "open" };
    const text = printable(key);
    if (text !== null) return { kind: "insert", text };
    return { kind: "ignore" };
  }

  // A waiting request owns its keys wherever focus sits: the answer is what the thread needs.
  // Words being typed are the exception: an "a" inside a sentence must never grant a permission.
  // Esc is no part of a sentence, and only refuses.
  const typedDigit =
    typing &&
    context.dockKind === "question" &&
    (isMessage || context.takesOnlyChoices !== true) &&
    /^[0-9]$/.test(keyName);
  const sendsMessage = isMessage && (keyName === "return" || keyName === "enter");
  if (
    context.dockKind !== null &&
    !(typing && context.dockKind === "approval" && keyName !== "escape") &&
    !typedDigit &&
    !sendsMessage
  ) {
    const dock = dockKey(key, context.dockKind);
    if (dock !== null) return dock;
  }

  if (context.focus === "sidebar") {
    if (keyName === "j" || keyName === "down") return { kind: "move", delta: 1 };
    if (keyName === "k" || keyName === "up") return { kind: "move", delta: -1 };
    if (keyName === "g") return { kind: "move", delta: key.shift === true ? 1000 : -1000 };
    if (keyName === "return" || keyName === "enter" || keyName === " ") return { kind: "open" };
    if (keyName === "escape") return { kind: "focus", delta: 1 };
    return { kind: "ignore" };
  }

  if (context.focus === "transcript") {
    if (keyName === "j" || keyName === "down") return { kind: "scroll", delta: -1 };
    if (keyName === "k" || keyName === "up") return { kind: "scroll", delta: 1 };
    if (keyName === "pagedown") return { kind: "scroll", delta: -10 };
    if (keyName === "pageup") return { kind: "scroll", delta: 10 };
    if (keyName === "g") {
      return key.shift === true ? { kind: "scrollBottom" } : { kind: "scroll", delta: 100000 };
    }
    if (keyName === "z") return { kind: key.shift === true ? "expandAll" : "expand" };
    if (keyName === "return" || keyName === "enter" || keyName === "escape") {
      return { kind: "focus", delta: 1 };
    }
    return { kind: "ignore" };
  }

  // Composer focus.
  if (keyName === "return" || keyName === "enter") return { kind: "send", delivery: "queue" };
  if (keyName === "escape") {
    if (context.busy) return { kind: "interrupt" };
    return { kind: "edit", op: "clear" };
  }
  if (keyName === "pageup") return { kind: "scroll", delta: 10 };
  if (keyName === "pagedown") return { kind: "scroll", delta: -10 };
  const edit = EDIT_KEYS[keyName];
  if (edit !== undefined) return { kind: "edit", op: edit };

  const text = printable(key);
  if (text !== null) return { kind: "insert", text };
  return { kind: "ignore" };
}

/**
 * Cycles focus between the conversation and the prompt. The right panel is an info panel (title,
 * Context, connected tools), not a list, so it holds no focus of its own — sessions open from the
 * picker (`Ctrl+O` / `/resume`) or the palette.
 */
export function nextFocus(current: Focus, delta: 1 | -1): Focus {
  const order: Focus[] = ["transcript", "composer"];
  const index = order.indexOf(current);
  const start = index < 0 ? 0 : index;
  return order[(start + delta + order.length) % order.length] ?? "composer";
}
