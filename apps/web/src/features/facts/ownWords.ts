/** Opens a code block, also in a list entry. Marks that close on the same line open none. */
const BLOCK_START = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}(?=[^`]*$)|~{3,})/;
const ONLY_A_MARK = /^\s*(`{3,}|~{3,})\s*$/;

/**
 * What the owner typed themselves in a message: a review comment or a preview note puts the lines
 * it is about above it as a quote, and pasted output stands in a code block.
 */
export function ownWords(message: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of message.split("\n")) {
    if (fence !== null) {
      if (ONLY_A_MARK.exec(line)?.[1]?.startsWith(fence) === true) fence = null;
      continue;
    }
    fence = BLOCK_START.exec(line)?.[1] ?? null;
    if (fence === null && !/^\s*>/.test(line)) kept.push(line);
  }
  return kept.join("\n").trim();
}
