import { useEffect, useState } from "react";

const MODIFIERS = new Set(["Control", "Meta"]);

/**
 * True while Ctrl (or Cmd) has been held on its own for `delayMs`, so shortcut hints can appear
 * on demand instead of always cluttering the sidebar. Using a chord cancels the reveal, and so
 * does losing window focus, which would otherwise strand the hints on screen.
 */
export function useModifierHold(delayMs = 300): boolean {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const reset = () => {
      window.clearTimeout(timer);
      timer = undefined;
      setHeld(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!MODIFIERS.has(event.key)) {
        reset();
        return;
      }
      if (event.repeat || timer !== undefined) return;
      timer = window.setTimeout(() => setHeld(true), delayMs);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (MODIFIERS.has(event.key)) reset();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", reset);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", reset);
    };
  }, [delayMs]);

  return held;
}
