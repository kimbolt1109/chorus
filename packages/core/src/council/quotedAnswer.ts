import { lastFencedBlock } from "./fencedBlocks.js";

/** How much of one answer is quoted in a cross-check or a verification. */
export const QUOTED_ANSWER_CHARS = 4_000;

/** Room for the line that says how much was cut, and the line breaks around it. */
const CUT_NOTE_CHARS = 60;

/**
 * One answer as a cross-check or the verifier is shown it. A long one loses the middle of its prose;
 * the block it ends with, which holds its position and key points, is quoted whole.
 */
export function quoteAnswer(rawText: string): string {
  if (rawText.length <= QUOTED_ANSWER_CHARS) return rawText;
  const found = lastFencedBlock(rawText, ["uriel-answer", "chorus-answer"]);
  const block = found === null ? "" : rawText.slice(found.start, found.end);
  const prose = (
    found === null ? rawText : rawText.slice(0, found.start) + rawText.slice(found.end)
  ).trim();
  const room = Math.max(0, QUOTED_ANSWER_CHARS - block.length - CUT_NOTE_CHARS);
  if (prose.length <= room) return [prose, block].filter((part) => part !== "").join("\n");

  const headLength = Math.ceil((room * 2) / 3);
  const tailLength = room - headLength;
  // A cut must not leave half of a surrogate pair: some providers refuse the whole request for it.
  const head = prose.slice(0, headLength).replace(/[\uD800-\uDBFF]$/, "");
  const tail = prose.slice(prose.length - tailLength).replace(/^[\uDC00-\uDFFF]/, "");
  const note = `[... ${prose.length - head.length - tail.length} characters left out ...]`;
  return [head, note, tail, block].filter((part) => part !== "").join("\n");
}
