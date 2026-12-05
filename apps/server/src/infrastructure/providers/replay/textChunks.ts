/** Streamed text arrives in this many pieces, so a reply shows several visible updates. */
export const STREAM_CHUNKS = 4;

const WHITESPACE = /\s/;

/**
 * Splits `text` into at most `parts` pieces whose concatenation is exactly `text`. Each cut lands
 * just after a whitespace character when one follows the nominal boundary, so words stay whole.
 */
export function chunkText(text: string, parts: number = STREAM_CHUNKS): string[] {
  if (text.length === 0) return [];
  const size = Math.ceil(text.length / Math.max(1, parts));
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = cutAfterWhitespace(text, start + size);
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

function cutAfterWhitespace(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (WHITESPACE.test(text.charAt(index))) return index + 1;
  }
  return text.length;
}
