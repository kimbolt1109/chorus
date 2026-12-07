import { useEffect, useEffectEvent } from "react";

import { platformModifier } from "@/lib/keyboard";

interface Shortcut {
  combo: string;
  global: boolean;
  blockWhileBusy: boolean;
  allowInEmptyInput: boolean;
  run(): void;
}

const registry = new Set<Shortcut>();
const codeKeys = new Map([
  ["KeyK", "k"],
  ["KeyN", "n"],
  ["Comma", ","],
  ["KeyB", "b"],
  ["KeyD", "d"],
  ["KeyY", "y"],
  ["KeyA", "a"],
  ["KeyJ", "j"],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Slash", "/"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Space", " "],
  ["Digit1", "1"],
  ["Digit2", "2"],
  ["Digit3", "3"],
  ["Digit4", "4"],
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
  const editing =
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
      null;
  const modal =
    (target instanceof Element && target.closest("dialog[open]")) ||
    document.querySelector("dialog[open]");
  const shortcut = [...registry].reverse().find((entry) => {
    if (!matches(event, entry.combo)) return false;
    if (entry.global) return true;
    if (modal !== null) return false;
    if (!editing) return true;
    return entry.allowInEmptyInput && isEmptyTextControl(target);
  });
  if (shortcut === undefined) return;
  event.preventDefault();
  if (shortcut.blockWhileBusy && modal?.querySelector("form[aria-busy=true]")) return;
  shortcut.run();
}

export function useShortcut(
  combo: string,
  handler: () => void,
  { global = false, blockWhileBusy = false, allowInEmptyInput = false, enabled = true } = {},
) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    if (!enabled) return;
    const shortcut = { combo, global, blockWhileBusy, allowInEmptyInput, run: () => run() };
    if (registry.size === 0) window.addEventListener("keydown", dispatchShortcut);
    registry.add(shortcut);
    return () => {
      registry.delete(shortcut);
      if (registry.size === 0) window.removeEventListener("keydown", dispatchShortcut);
    };
  }, [combo, global, blockWhileBusy, allowInEmptyInput, enabled]);
}
