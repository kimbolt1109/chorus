const REMOVED_SHOWN = 3;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * A diff for a card that shows only its first `rows` lines. Long removals lose their end, because
 * what will be written matters more there. What is left out is said on an `@@` line.
 */
export function previewDiff(diff: string, rows: number): string {
  const all = diff.split("\n");
  if (all.length <= rows) return diff;
  const lines: string[] = [];
  let [oldLine, newLine, oldLeft, newLeft, removals] = [0, 0, 0, 0, 0];
  const endRemovals = (): void => {
    const hidden = removals - REMOVED_SHOWN;
    if (hidden > 0) {
      const where = `-${oldLine},${oldLeft} +${newLine},${newLeft}`;
      lines.push(`@@ ${where} @@ ${hidden} more removed line${hidden === 1 ? "" : "s"}`);
    }
    removals = 0;
  };
  for (const line of all) {
    if (oldLeft > 0 && line.startsWith("-")) {
      oldLine += 1;
      oldLeft -= 1;
      removals += 1;
      if (removals <= REMOVED_SHOWN) lines.push(line);
      continue;
    }
    if (removals > REMOVED_SHOWN && line.startsWith("\\")) continue;
    endRemovals();
    lines.push(line);
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      [oldLine, oldLeft, newLine, newLeft] = hunk
        .slice(1)
        .map((part: string | undefined) => Number(part ?? 1)) as [number, number, number, number];
    } else if (line.startsWith("+") && newLeft > 0) {
      newLine += 1;
      newLeft -= 1;
    } else if (line.startsWith(" ")) {
      oldLine += 1;
      oldLeft -= 1;
      newLine += 1;
      newLeft -= 1;
    }
  }
  endRemovals();
  return lines.join("\n");
}
