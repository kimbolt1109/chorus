/** Where the last fenced block carrying one of `tags` sits in a reply, and what it holds. */
export function lastFencedBlock(
  text: string,
  tags: readonly string[],
): { start: number; end: number; body: string } | null {
  const tagGroup = tags.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  // The closing fence starts a line or ends one. A fence quoted inside a JSON value does neither:
  // the value's closing quote follows it, and a string cannot hold a raw newline.
  const pattern = new RegExp(
    "```(?:" +
      tagGroup +
      ")\\s*\\r?\\n([\\s\\S]*?)(?:\\r?\\n[ \\t]*```|```(?=[ \\t]*(?:\\r?\\n|$)))",
    "gi",
  );
  let last: { start: number; end: number; body: string } | null = null;
  for (const match of text.matchAll(pattern)) {
    const body = match[1];
    if (body !== undefined) {
      last = { start: match.index, end: match.index + match[0].length, body: body.trim() };
    }
  }
  return last;
}
