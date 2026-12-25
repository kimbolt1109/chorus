/** The most command or terminal output a view keeps; older text is dropped. */
export const OUTPUT_TAIL_CHARS = 262_144;

/** `current` with `text` added, cut to its last `limit` characters. */
export function appendTail(current: string, text: string, limit = OUTPUT_TAIL_CHARS): string {
  const joined = current + text;
  return joined.length <= limit ? joined : joined.slice(joined.length - limit);
}
