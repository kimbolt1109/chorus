/**
 * The most each of several texts may keep so that together they fill `room` and no more: a text
 * shorter than that stays whole, and what it leaves goes to the longer ones. Infinity when all fit.
 */
export function evenShare(sizes: readonly number[], room: number): number {
  const ascending = [...sizes].sort((a, b) => a - b);
  let left = room;
  for (const [at, size] of ascending.entries()) {
    const sharers = ascending.length - at;
    if (size * sharers > left) return Math.max(0, Math.floor(left / sharers));
    left -= size;
  }
  return Infinity;
}

/** The start of a text, and how much of it is missing. */
export function startOfText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()} (${text.length - maxChars} more characters left out)`;
}

/** The end of a text, begun at a new line or word where one is near. */
export function endOfText(text: string, maxChars: number): string {
  const whole = text.trim();
  if (whole.length <= maxChars) return whole;
  const end = whole.slice(-maxChars);
  const near = end.slice(0, Math.floor(maxChars / 4));
  const line = near.indexOf("\n");
  const at = line === -1 ? near.search(/\s/) : line;
  return `(start left out) ${end.slice(at + 1).trimStart()}`;
}
