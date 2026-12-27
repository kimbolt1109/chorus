/** Keys that follow each other within this time belong to the same text. */
const SAME_TEXT_MS = 2_000;

/** The text field the owner wrote in last, until they turn to something else. */
let field: Element | null = null;
/** When they last pressed a key, or the field went away. */
let busyAt = 0;
let lost = false;

function isGone(element: Element): boolean {
  return !element.isConnected || element.matches(":disabled");
}

export function isTextField(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
      null
  );
}

function onFocusIn({ target }: FocusEvent) {
  field = isTextField(target) ? target : null;
}

/** Chromium also reports this for a field that is taken off the page. */
function onFocusOut() {
  busyAt = performance.now();
}

function onPointerDown() {
  if (field !== null && isGone(field)) field = null;
}

function onKeyDown() {
  const now = performance.now();
  const gone = field !== null && isGone(field);
  lost = gone && now - busyAt < SAME_TEXT_MS;
  if (gone && !lost) field = null;
  busyAt = now;
}

/** Follows where the owner writes; needed before a key press can be told to be lost. */
export function watchTyping(): () => void {
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    field = null;
    lost = false;
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}

/** The view just changed: a field that is gone now may have gone with it, whatever the browser said. */
export function noteViewChange(): void {
  if (field !== null && isGone(field)) busyAt = performance.now();
}

/**
 * Whether the key now being handled was meant for a text field that has just disappeared. It
 * reaches the page instead, where it must not merge, approve or delete anything. This ends when
 * the owner stops typing for a moment, clicks, or moves the focus.
 */
export function isLostKey(): boolean {
  return lost;
}
