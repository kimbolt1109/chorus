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

/**
 * The chord a command currently uses: a `null` override unbinds it, a string
 * replaces the default, and an absent key keeps the default.
 */
export function bindingForCommand(
  commandId: KeybindingCommandId,
  overrides: Readonly<Record<string, string | null>> = {},
): string | null {
  if (Object.prototype.hasOwnProperty.call(overrides, commandId)) {
    return overrides[commandId] ?? null;
  }
  return defaultChord(commandId);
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
      return value;
    }
    if (token?.kind === "word") {
      take();
      return context[token.value as KeybindingContextKey] === true;
    }
    return false;
  }

  const result = parseOr();
  return index === tokens.length ? result : false;
}

export interface BindingConflict {
  chord: string;
  commandIds: KeybindingCommandId[];
}

/** Chords bound to more than one command, so Settings can warn before saving. */
export function bindingConflicts(
  bindings: Readonly<Record<string, string | null>>,
): BindingConflict[] {
  const byChord = new Map<string, KeybindingCommandId[]>();
  for (const commandId of COMMAND_IDS) {
    const chord = bindingForCommand(commandId, bindings);
    if (chord === null || chord.trim() === "") continue;
    const key = chord.toLowerCase();
    const list = byChord.get(key);
    if (list === undefined) byChord.set(key, [commandId]);
    else list.push(commandId);
  }
  return [...byChord.entries()]
    .filter(([, commandIds]) => commandIds.length > 1)
    .map(([chord, commandIds]) => ({ chord, commandIds }));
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

/**
 * Turns a key press into the chord string the shortcut matcher reads, such as
 * `Mod+Shift+U`. Returns `null` while only modifiers are held.
 */
export function chordFromKeyboardEvent(event: ChordEvent): string | null {
  if (LONE_KEYS.has(event.key)) return null;
  const parts: string[] = [];
  const metaIsMod = (event.platform ?? navigator.platform).includes("Mac");
  const modPressed = metaIsMod ? event.metaKey : event.ctrlKey;
  if (modPressed) parts.push("Mod");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  const named = NAMED_KEYS[event.key];
  const single = event.key.length === 1 ? event.key.toUpperCase() : undefined;
  if (event.key === "+") return null;
  parts.push(named ?? single ?? event.key);
  return parts.join("+");
}

function closestOrDocument(selector: string): Element | null {
  const active = document.activeElement;
  return active instanceof Element ? active.closest(selector) : null;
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
    terminalOpen: document.querySelector(".term") !== null,
    previewFocus: closestOrDocument(".panel__preview") !== null,
    previewOpen: document.querySelector(".panel__preview") !== null,
    rightPanelOpen: document.querySelector("#chorus-panel:not([hidden])") !== null,
    usagePageOpen: document.querySelector(".usage") !== null,
    composerFocus: composer !== null && composer.closest(".composer__text") !== null,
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
  return chord
    .split("+")
    .map((part) => (part === "Mod" ? modifier : part))
    .join("+");
}
