/**
 * Text on one line: whitespace and control characters become single spaces, the rest is cut. A cut
 * that falls inside an emoji leaves the whole emoji out.
 */
export function oneLine(text: string, limit: number): string {
  const flat = flatten(text);
  if (flat.length <= limit) return flat;
  return `${flat
    .slice(0, limit - 1)
    .replace(/\p{Cs}$/u, "")
    .trimEnd()}…`;
}

/** The same, but with the end of a long text kept, where a log says what went wrong. */
export function lastOfLine(text: string, limit: number): string {
  const flat = flatten(text);
  if (flat.length <= limit) return flat;
  return `…${flat
    .slice(1 - limit)
    .replace(/^\p{Cs}/u, "")
    .trimStart()}`;
}

function flatten(text: string): string {
  return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}
