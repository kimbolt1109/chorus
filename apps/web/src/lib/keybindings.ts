import { newThreadBinding, platformModifier } from "@/lib/keyboard";

export type KeybindingCommandId =
  | "palette.open"
  | "sidebar.toggle"
  | "panel.toggle"
  | "chat.new"
  | "team.new"
  | "settings.open"
  | "usage.open"
  | "chat.find"
  | "thread.undo"
  | "thread.stop"
  | "navigation.back"
  | "navigation.forward"
  | "theme.cycle"
  | "focus.nextRegion"
  | "focus.prevRegion";

export type KeybindingContextKey =
  | "terminalFocus"
  | "terminalOpen"
  | "previewFocus"
  | "previewOpen"
  | "rightPanelOpen"
  | "usagePageOpen"
  | "composerFocus"
  | "turnRunning"
  | "composerEmpty"
  | "editableFocus"
  | "isWeb"
  | "isDesktop";

export type KeybindingContext = Readonly<Record<KeybindingContextKey, boolean>>;

export const KEYBINDING_CONTEXT_KEYS: readonly KeybindingContextKey[] = [
  "terminalFocus",
  "terminalOpen",
  "previewFocus",
  "previewOpen",
  "rightPanelOpen",
  "usagePageOpen",
  "composerFocus",
  "turnRunning",
  "composerEmpty",
  "editableFocus",
  "isWeb",
  "isDesktop",
];

export interface KeybindingDefinition {
  /** Shown in the Keybindings table. */
  label: string;
  /** `when` expression; an empty string always applies. */
  when: string;
  /** Default chord, or `null` when the command starts unbound. */
  default: string | (() => string) | null;
}

/** The desktop app runs inside Electron or an installed standalone window. */
export function isDesktopApp(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /\bElectron\//i.test(navigator.userAgent) ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches)
  );
}

const command = (
  label: string,
  when: string,
  chord: string | (() => string) | null,
): KeybindingDefinition => ({ label, when, default: chord });

/** Every command a person can bind, with the chord it ships with. */
export const DEFAULT_KEYBINDINGS: Record<KeybindingCommandId, KeybindingDefinition> = {
  "palette.open": command("Open command palette", "", "Mod+K"),
  "sidebar.toggle": command("Toggle sidebar", "!terminalFocus", "Mod+B"),
  "panel.toggle": command("Toggle right panel", "", "Mod+Shift+D"),
  "chat.new": command("New thread", "", () => newThreadBinding()),
  "team.new": command("New team run", "", "Mod+Shift+N"),
  "settings.open": command("Open settings", "", "Mod+,"),
  "usage.open": command("Open usage", "!terminalFocus && !editableFocus", "Mod+U"),
  "chat.find": command("Find in thread", "!terminalFocus && !previewFocus", "Mod+F"),
  "thread.undo": command("Undo last thread action", "!editableFocus", "Mod+Z"),
  "thread.stop": command("Stop the running turn", "", null),
  "navigation.back": command("Go back", "!editableFocus", "Mod+["),
  "navigation.forward": command("Go forward", "!editableFocus", "Mod+]"),
  "theme.cycle": command("Cycle theme", "", "Mod+Alt+Shift+A"),
  "focus.nextRegion": command("Focus next region", "", () => (isDesktopApp() ? "F6" : "Mod+F6")),
  "focus.prevRegion": command("Focus previous region", "", () =>
    isDesktopApp() ? "Shift+F6" : "Mod+Shift+F6",
  ),
};

export const COMMAND_IDS = Object.keys(DEFAULT_KEYBINDINGS) as KeybindingCommandId[];

export function isCommandId(value: string): value is KeybindingCommandId {
  return Object.prototype.hasOwnProperty.call(DEFAULT_KEYBINDINGS, value);
}

/** The command's display label, falling back to the id for unknown commands. */
export function labelForCommand(commandId: string): string {
  return isCommandId(commandId) ? DEFAULT_KEYBINDINGS[commandId].label : commandId;
}

/**
 * The whole `keybindings` record after one edit: a chord binds the command,
 * `null` unbinds it, and `undefined` drops the override so the shipped chord
 * applies again.
 */
export function nextKeybindings(
  current: Readonly<Record<string, string | null>>,
  commandId: KeybindingCommandId,
  chord: string | null | undefined,
): Record<string, string | null> {
  const next: Record<string, string | null> = { ...current };
  if (chord === undefined) delete next[commandId];
  else next[commandId] = chord;
  return next;
}

/** The command's shipped chord, resolved lazily so the platform is read at call time. */
export function defaultChord(commandId: KeybindingCommandId): string | null {
  const chord = DEFAULT_KEYBINDINGS[commandId].default;
  return typeof chord === "function" ? chord() : chord;
}

const CHORD_WORDS = new Map([
  ["mod", "Mod"],
  ["shift", "Shift"],
  ["alt", "Alt"],
  ["ctrl", "Ctrl"],
  ["cmd", "Cmd"],
]);

/** A chord with modifier names in their canonical case and single letters upper-cased. */
function canonicalChord(chord: string): string {
  return chord
    .split("+")
    .map((part) => {
      const word = CHORD_WORDS.get(part.toLowerCase());
      if (word !== undefined) return word;
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join("+");
}

/**
 * The chord a command currently uses: a `null` override unbinds it, a string
 * replaces the default, and an absent key keeps the default.
 */
export function bindingForCommand(
  commandId: KeybindingCommandId,
  overrides: Readonly<Record<string, string | null>> = {},
): string | null {
  if (Object.prototype.hasOwnProperty.call(overrides, commandId)) {
    const chord = overrides[commandId];
    return chord === undefined || chord === null ? null : canonicalChord(chord);
  }
  return defaultChord(commandId);
}

/**
 * A chord as the `aria-keyshortcuts` attribute reads it, with `Mod` replaced by
 * the platform's modifier key; `undefined` when the command is unbound.
 */
export function ariaKeyShortcuts(chord: string | null | undefined): string | undefined {
  if (chord === null || chord === undefined || chord.trim() === "") return undefined;
  return canonicalChord(chord)
    .split("+")
    .map((part) => (part === "Mod" ? platformModifier() : part))
    .join("+");
}

type Token = { kind: "and" | "or" | "not" | "(" | ")" } | { kind: "word"; value: string };

function tokenize(expr: string): Token[] | null {
  const tokens: Token[] = [];
  let index = 0;
  while (index < expr.length) {
    const char = expr[index] ?? "";
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const two = expr.slice(index, index + 2);
    if (two === "&&" || two === "||") {
      tokens.push({ kind: two === "&&" ? "and" : "or" });
      index += 2;
      continue;
    }
    if (char === "!") {
      tokens.push({ kind: "not" });
      index += 1;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ kind: char });
      index += 1;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expr.slice(index));
    if (word === null) return null;
    tokens.push({ kind: "word", value: word[0] });
    index += word[0].length;
  }
  return tokens;
}

/**
 * Evaluates a `when` clause over the documented context keys: `!`, `&&`, `||` and
 * parentheses, with unknown keys false and an empty clause true.
 */
export function evaluateWhen(expr: string, context: Partial<KeybindingContext>): boolean {
  if (expr.trim() === "") return true;
  const parsed = tokenize(expr);
  if (parsed === null) return false;
  const tokens: Token[] = parsed;
  let index = 0;
  let invalid = false;

  function peek(): Token | undefined {
    return tokens[index];
  }

  function take(): Token | undefined {
    const token = tokens[index];
    index += 1;
    return token;
  }

  function parseOr(): boolean {
    let value = parseAnd();
    while (peek()?.kind === "or") {
      take();
      const right = parseAnd();
      value = value || right;
    }
    return value;
  }

  function parseAnd(): boolean {
    let value = parseUnary();
    while (peek()?.kind === "and") {
      take();
      const right = parseUnary();
      value = value && right;
    }
    return value;
  }

  function parseUnary(): boolean {
    const token = peek();
    if (token?.kind === "not") {
      take();
      return !parseUnary();
    }
    if (token?.kind === "(") {
      take();
      const value = parseOr();
      if (peek()?.kind === ")") take();
      else invalid = true;
      return value;
    }
    if (token?.kind === "word") {
      take();
      return context[token.value as KeybindingContextKey] === true;
    }
    invalid = true;
    return false;
  }

  const result = parseOr();
  return !invalid && index === tokens.length ? result : false;
}

export interface BindingConflict {
  /** The shared chord in canonical case, such as `Mod+K`. */
  chord: string;
  commandIds: KeybindingCommandId[];
}

/** Chords bound to more than one command, so Settings can warn before saving. */
export function bindingConflicts(
  bindings: Readonly<Record<string, string | null>>,
): BindingConflict[] {
  const byChord = new Map<string, BindingConflict>();
  for (const commandId of COMMAND_IDS) {
    const chord = bindingForCommand(commandId, bindings);
    if (chord === null || chord.trim() === "") continue;
    const key = chord.toLowerCase();
    const existing = byChord.get(key);
    if (existing === undefined) byChord.set(key, { chord, commandIds: [commandId] });
    else existing.commandIds.push(commandId);
  }
  return [...byChord.values()].filter((conflict) => conflict.commandIds.length > 1);
}

/** A `KeyboardEvent` narrowed to what chord capture reads. */
export interface ChordEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  platform?: string;
}

const LONE_KEYS = new Set(["Control", "Meta", "Alt", "Shift", "AltGraph", "Dead", "Unidentified"]);
const NAMED_KEYS: Record<string, string> = {
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Enter: "Enter",
  Escape: "Esc",
  Backspace: "Backspace",
  Delete: "Delete",
  Tab: "Tab",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  " ": "Space",
};

function keyFromCode(code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit !== null) return digit[1];
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter !== null) return letter[1];
  return undefined;
}

/**
 * Turns a key press into the chord string the shortcut matcher reads, such as
 * `Mod+Shift+U`. Returns `null` while only modifiers are held.
 */
export function chordFromKeyboardEvent(event: ChordEvent): string | null {
  if (LONE_KEYS.has(event.key)) return null;
  if (event.key === "+") return null;
  const parts: string[] = [];
  const metaIsMod = (event.platform ?? navigator.platform).includes("Mac");
  const modPressed = metaIsMod ? event.metaKey : event.ctrlKey;
  if (modPressed) parts.push("Mod");
  if (metaIsMod && event.ctrlKey) parts.push("Ctrl");
  if (!metaIsMod && event.metaKey) parts.push("Cmd");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  const named = NAMED_KEYS[event.key];
  const transformed = (event.shiftKey || event.altKey) && !/^[A-Za-z0-9]$/.test(event.key);
  const physical = transformed ? keyFromCode(event.code) : undefined;
  const single = event.key.length === 1 ? event.key.toUpperCase() : undefined;
  parts.push(named ?? physical ?? single ?? event.key);
  return parts.join("+");
}

function closestOrDocument(selector: string): Element | null {
  const active = document.activeElement;
  return active instanceof Element ? active.closest(selector) : null;
}

function hasVisibleElement(selector: string): boolean {
  for (const element of document.querySelectorAll(selector)) {
    if (element.closest("[hidden]") === null) return true;
  }
  return false;
}

function activeTextControl(): HTMLTextAreaElement | HTMLInputElement | null {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) return active;
  return null;
}

function editableFocus(): boolean {
  const active = document.activeElement;
  return (
    active instanceof Element &&
    active.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
      null
  );
}

/**
 * The current context keys, read from the live DOM: which pane holds focus, what
 * is open, and whether the selected surface is web or the desktop app.
 */
export function keybindingContext(): KeybindingContext {
  const composer = activeTextControl();
  const desktop = isDesktopApp();
  return {
    terminalFocus: closestOrDocument(".term") !== null,
    terminalOpen: hasVisibleElement(".term"),
    previewFocus: closestOrDocument(".panel__preview") !== null,
    previewOpen: hasVisibleElement(".panel__preview"),
    rightPanelOpen: document.querySelector("#chorus-panel:not([hidden])") !== null,
    usagePageOpen: hasVisibleElement(".usage-page"),
    composerFocus:
      composer !== null &&
      (composer.matches(".composer__text") || composer.closest(".composer__text") !== null),
    turnRunning: document.querySelector(".composer--busy") !== null,
    composerEmpty: composer === null || composer.value.trim() === "",
    editableFocus: editableFocus(),
    isWeb: !desktop,
    isDesktop: desktop,
  };
}

/** Human label for a chord, using the platform's own modifier name. */
export function chordLabel(chord: string): string {
  const modifier = platformModifier() === "Meta" ? "Cmd" : "Ctrl";
  return canonicalChord(chord)
    .split("+")
    .map((part) => (part === "Mod" ? modifier : part))
    .join("+");
}
