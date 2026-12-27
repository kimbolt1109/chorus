/** Keys that follow each other within this time belong to the same text. */
const SAME_TEXT_MS = 2_000;
/** A double letter is typed faster than this; the same key later than that is pressed on purpose. */
const DOUBLE_LETTER_MS = 700;

const MODIFIERS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta"]);

/** The text field the owner wrote in last, until they turn to something else. */
interface Writing {
  field: Element;
  lastKey: KeyboardEvent | null;
  /** When the last key was pressed, or the field got the focus. */
  lastAt: number;
  /** When the field lost the focus or was first seen to be gone. */
  leftAt: number | null;
}

let writing: Writing | null = null;
let lost = false;

function isGone({ field }: Writing): boolean {
  return !field.isConnected || field.matches(":disabled");
}

export function isTextField(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
      null
  );
}

/**
 * Whether the text was sent with its last key and the field went away with it. A box that its send
 * key has emptied stayed for the next message, so there the owner may well be writing again.
 */
function wasSent({ field, lastKey }: Writing): boolean {
  if (lastKey?.key !== "Enter" || lastKey.isComposing) return false;
  if (field instanceof HTMLInputElement) return field.value.trim() !== "";
  // An Enter that nobody took is a new line.
  return (
    field instanceof HTMLTextAreaElement && lastKey.defaultPrevented && field.value.trim() !== ""
  );
}

/** Whether a key pressed after the field has gone was still meant for it. */
function belongsToText(current: Writing, { key }: KeyboardEvent, now: number): boolean {
  const isAgain = key === current.lastKey?.key;
  if (!isAgain && wasSent(current)) return false;
  current.leftAt ??= current.lastAt;
  if (now - current.leftAt < SAME_TEXT_MS) return true;
  return now - current.lastAt < (isAgain ? DOUBLE_LETTER_MS : SAME_TEXT_MS);
}

function onFocusIn({ target }: FocusEvent) {
  writing = isTextField(target)
    ? { field: target, lastKey: null, lastAt: performance.now(), leftAt: null }
    : null;
}

/** Chromium also reports this for a field that is taken off the page. */
function onFocusOut() {
  if (writing !== null) writing.leftAt ??= performance.now();
}

function onPointerDown() {
  if (writing !== null && isGone(writing)) writing = null;
}

function onKeyDown(event: KeyboardEvent) {
  if (MODIFIERS.has(event.key)) return;
  const now = performance.now();
  lost = writing !== null && isGone(writing) && belongsToText(writing, event, now);
  if (writing === null) return;
  if (isGone(writing) && !lost) {
    writing = null;
    return;
  }
  writing.lastKey = event;
  writing.lastAt = now;
}

/** Follows where the owner writes; needed before a key press can be told to be lost. */
export function watchTyping(): () => void {
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    writing = null;
    lost = false;
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}

/** The view just changed: a field that is gone now may have gone with it, whatever the browser said. */
export function noteViewChange(): void {
  if (writing !== null && isGone(writing)) writing.leftAt ??= performance.now();
}

/**
 * Whether the key now being handled was meant for a text field that has just disappeared. It
 * reaches the page instead, where it must not merge, approve or delete anything. This ends when
 * the owner stops typing for a moment, presses the same key again on purpose, clicks, or moves
 * the focus.
 */
export function isLostKey(): boolean {
  return lost;
}
