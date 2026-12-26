/** The longest preview an item may carry. */
export const PREVIEW_MAX = 16_384;

/** The start of a text: what a reader wants of a file or a search. */
export function previewStart(text: string, max = PREVIEW_MAX): string {
  if (text.length <= max) return text;
  return copied(text.slice(0, isHalf(text, max - 1, 0xd800) ? max - 1 : max));
}

/** The end of a text: what a reader wants of a command's output. */
export function previewEnd(text: string): string {
  return text.length <= PREVIEW_MAX ? text : copied(endOf(text));
}

/**
 * The end of an output that grows piece by piece. Copying it for every piece is slow, so this may
 * be a slice, but never one of a text longer than two previews.
 */
export function extendedEnd(end: string, added: string): string {
  const text = end + added;
  return text.length <= 2 * PREVIEW_MAX ? endOf(text) : previewEnd(text);
}

function endOf(text: string): string {
  const from = Math.max(text.length - PREVIEW_MAX, 0);
  return text.slice(isHalf(text, from, 0xdc00) ? from + 1 : from);
}

/** True for the first (0xd800) or second (0xdc00) half of a character that takes two units. */
function isHalf(text: string, index: number, half: 0xd800 | 0xdc00): boolean {
  return (text.charCodeAt(index) & 0xfc00) === half;
}

/** A slice of a long string keeps the whole string in memory, so a preview is copied out of it. */
function copied(slice: string): string {
  return Buffer.from(slice, "utf16le").toString("utf16le");
}
