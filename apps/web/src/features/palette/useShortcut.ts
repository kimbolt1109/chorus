import { useEffect, useEffectEvent } from "react";

interface Shortcut {
  combo: string;
  global: boolean;
  run(): void;
}

const registry = new Set<Shortcut>();

function matches(event: KeyboardEvent, combo: string) {
  const parts = combo.toLowerCase().split("+");
  const key = parts.pop();
  const mod = parts.includes("mod");
  return (
    event.key.toLowerCase() === key &&
    event.shiftKey === parts.includes("shift") &&
    event.altKey === parts.includes("alt") &&
    (mod
      ? event.ctrlKey !== event.metaKey
      : event.ctrlKey === parts.includes("ctrl") && event.metaKey === parts.includes("cmd"))
  );
}

function dispatchShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat) return;
  const target = event.target;
  const editing =
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
      null;
  const shortcut = [...registry]
    .reverse()
    .find((entry) => (entry.global || !editing) && matches(event, entry.combo));
  if (shortcut === undefined) return;
  event.preventDefault();
  shortcut.run();
}

export function useShortcut(combo: string, handler: () => void, { global = false } = {}) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    const shortcut = { combo, global, run: () => run() };
    if (registry.size === 0) window.addEventListener("keydown", dispatchShortcut);
    registry.add(shortcut);
    return () => {
      registry.delete(shortcut);
      if (registry.size === 0) window.removeEventListener("keydown", dispatchShortcut);
    };
  }, [combo, global]);
}
