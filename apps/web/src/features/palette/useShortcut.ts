import { useEffect, useEffectEvent } from "react";

import { platformModifier } from "@/lib/keyboard";

import { isLostKey, isTextField, noteViewChange, watchTyping } from "./lostTyping";

interface Shortcut {
  combo: string;
  global: boolean;
  allowInModal: boolean | undefined;
  blockWhileBusy: boolean;
  allowInEmptyInput: boolean;
  decides: boolean;
  when(): boolean;
  run(): void;
}

const registry = new Set<Shortcut>();
let stopListening: (() => void) | undefined;
const codeKeys = new Map<string, string>([
  ...Array.from({ length: 26 }, (_, index): [string, string] => {
    const letter = String.fromCharCode(65 + index);
    return [`Key${letter}`, letter.toLowerCase()];
  }),
  ...Array.from({ length: 10 }, (_, index): [string, string] => [`Digit${index}`, String(index)]),
  ["Comma", ","],
  ["Period", "."],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Slash", "/"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Minus", "-"],
  ["Equal", "="],
  ["Backquote", "`"],
  ["Space", " "],
]);

/** A few keys read differently in a recorded chord and on the keyboard. */
function normalKey(value: string | undefined): string | undefined {
  if (value === " ") return "space";
  if (value === "esc") return "escape";
  return value;
}

function matches(event: KeyboardEvent, combo: string) {
  const parts = combo.toLowerCase().split("+");
  const key = parts.pop();
  const mod = parts.includes("mod") ? platformModifier() : undefined;
  const interpreted =
    /^[ -~]+$/.test(event.key) && !["Dead", "Unidentified", "Process"].includes(event.key);
  const fromCode = codeKeys.get(event.code);
  const useKey =
    interpreted && !(event.shiftKey && event.code.startsWith("Digit") && fromCode !== undefined);
  const pressed = normalKey(
    useKey ? event.key.toLowerCase() : (fromCode ?? event.key.toLowerCase()),
  );
  return (
    (pressed === key || pressed === normalKey(key)) &&
    event.shiftKey === parts.includes("shift") &&
    event.altKey === parts.includes("alt") &&
    event.ctrlKey === (mod === "Control" || parts.includes("ctrl")) &&
    event.metaKey === (mod === "Meta" || parts.includes("cmd"))
  );
}

function isEmptyTextControl(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return target.value.trim() === "";
  if (target instanceof HTMLInputElement) {
    const type = target.type.toLowerCase();
    if (["button", "checkbox", "radio", "submit", "reset", "file"].includes(type)) return true;
    return target.value.trim() === "";
  }
  return false;
}

function dispatchShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat) return;
  const target = event.target;
  const editing = isTextField(target);
  const modal =
    (target instanceof Element && target.closest("dialog[open]")) ||
    document.querySelector("dialog[open]");
  const shortcut = [...registry].reverse().find((entry) => {
    if (!matches(event, entry.combo)) return false;
    if (entry.decides && isLostKey()) return false;
    const allowedInModal = entry.allowInModal ?? entry.global;
    if (modal !== null && !allowedInModal) return false;
    if (!entry.global && editing && !(entry.allowInEmptyInput && isEmptyTextControl(target))) {
      return false;
    }
    return entry.when();
  });
  if (shortcut === undefined) return;
  event.preventDefault();
  if (shortcut.blockWhileBusy && modal?.querySelector("form[aria-busy=true]")) return;
  shortcut.run();
}

function listen(): () => void {
  const stopWatching = watchTyping();
  window.addEventListener("keydown", dispatchShortcut);
  return () => {
    stopWatching();
    window.removeEventListener("keydown", dispatchShortcut);
  };
}

export function useShortcut(
  combo: string,
  handler: () => void,
  {
    global = false,
    allowInModal,
    blockWhileBusy = false,
    allowInEmptyInput = false,
    decides = false,
    enabled = true,
    when,
  }: {
    global?: boolean;
    allowInModal?: boolean;
    blockWhileBusy?: boolean;
    allowInEmptyInput?: boolean;
    /** It merges, approves or deletes, so it never takes a key meant for a field that has gone. */
    decides?: boolean;
    enabled?: boolean;
    when?: () => boolean;
  } = {},
) {
  const run = useEffectEvent(handler);
  const checkWhen = useEffectEvent(() => (when === undefined ? true : when()));
  useEffect(() => {
    if (!enabled) return;
    const shortcut: Shortcut = {
      combo,
      global,
      allowInModal,
      blockWhileBusy,
      allowInEmptyInput,
      decides,
      when: () => checkWhen(),
      run: () => run(),
    };
    if (decides) noteViewChange();
    stopListening ??= listen();
    registry.add(shortcut);
    return () => {
      registry.delete(shortcut);
      if (registry.size > 0) return;
      stopListening?.();
      stopListening = undefined;
    };
  }, [combo, global, allowInModal, blockWhileBusy, allowInEmptyInput, decides, enabled]);
}
