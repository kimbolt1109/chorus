import { wellFormed } from "@/lib/wellFormed.js";

/** What an agent says in its own words, as one line without characters that nobody sees. */
export function proseLine(text: string, max: number): string {
  const line = text
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim();
  return cut(line, max);
}

/**
 * A command, pattern or path on one line. Each character that hides or reorders what is there gets
 * a sign in its place, so that the line cannot pass for another one.
 */
export function literalLine(text: string, max: number): string {
  const line = text
    .trim()
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/(?! )[\p{Cc}\p{Cf}\p{Z}]/gu, "\ufffd");
  return cut(line, max);
}

/** A folder as `literalLine` shows it, but with every space: with one less it is another folder. */
export function folderLine(path: string, max: number): string {
  return cut(path.replace(/(?!\p{Zs})[\p{Cc}\p{Cf}\p{Z}]/gu, "\ufffd"), max);
}

function cut(line: string, max: number): string {
  return line.length > max ? `${wellFormed(line.slice(0, max - 1))}…` : line;
}
