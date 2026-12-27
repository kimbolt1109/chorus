import { wellFormed } from "@/lib/wellFormed.js";

/**
 * Text from an agent as one line of at most `max` characters, for a place where the owner decides
 * by reading it: without line breaks and without characters that hide or reorder what is there.
 */
export function shortLine(text: string, max: number): string {
  const line = text
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim();
  return line.length > max ? `${wellFormed(line.slice(0, max - 1))}…` : line;
}
