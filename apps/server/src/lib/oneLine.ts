/** Text on one line: whitespace and control characters become single spaces, the rest is cut. */
export function oneLine(text: string, limit: number): string {
  const flat = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/** The same, but with the end of a long text kept, where a log says what went wrong. */
export function lastOfLine(text: string, limit: number): string {
  const flat = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return flat.length > limit ? `…${flat.slice(1 - limit).trimStart()}` : flat;
}
