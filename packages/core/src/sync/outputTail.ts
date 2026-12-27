/** The most command or terminal output a view keeps; older text is dropped. */
export const OUTPUT_TAIL_CHARS = 262_144;

/** `current` with `text` added, cut to its last `limit` characters. */
export function appendTail(current: string, text: string, limit = OUTPUT_TAIL_CHARS): string {
  const joined = current + text;
  return joined.length <= limit ? joined : joined.slice(joined.length - limit);
}

/**
 * A text that is still being written: the live stream, unless that has fallen behind the saved
 * copy. A full stream holds only the end of the text, which is still the newest part of it.
 */
export function newestText(saved: string, live: string | null | undefined): string {
  const streamed = live ?? "";
  return streamed.length < Math.min(saved.length, OUTPUT_TAIL_CHARS) ? saved : streamed;
}
