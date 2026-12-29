/** `removed[i]` is 1 when old line i goes away, `added[j]` is 1 when new line j is new. */
export interface LineChanges {
  removed: Uint8Array;
  added: Uint8Array;
}

/** Past either limit the changed middle is replaced as a whole, which is right but longer. */
const MAX_EDITS = 1000;
const MAX_STEPS = 4_000_000;

export function changedLines(before: readonly string[], after: readonly string[]): LineChanges {
  const removed = new Uint8Array(before.length);
  const added = new Uint8Array(after.length);
  let start = 0;
  let endBefore = before.length;
  let endAfter = after.length;
  while (start < endBefore && start < endAfter && before[start] === after[start]) start += 1;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }

  const ids = new Map<string, number>();
  const old = lineIds(before.slice(start, endBefore), ids);
  const next = lineIds(after.slice(start, endAfter), ids);
  const rounds = old.length === 0 || next.length === 0 ? undefined : searchEdits(old, next);
  if (rounds === undefined) {
    removed.fill(1, start, endBefore);
    added.fill(1, start, endAfter);
    return { removed, added };
  }

  let x = old.length;
  let y = next.length;
  for (let edits = rounds.length; edits > 0; edits -= 1) {
    const diagonal = x - y;
    const furthest = rounds[edits - 1] ?? new Int32Array();
    const at = (k: number): number => furthest[k + edits - 1] ?? -1;
    const isInsertion =
      diagonal === -edits || (diagonal !== edits && at(diagonal - 1) < at(diagonal + 1));
    const from = isInsertion ? diagonal + 1 : diagonal - 1;
    x = at(from);
    y = x - from;
    if (isInsertion) added[start + y] = 1;
    else removed[start + x] = 1;
  }
  return { removed, added };
}

/** Equal lines get equal numbers, so the search compares numbers instead of text. */
function lineIds(lines: readonly string[], ids: Map<string, number>): Int32Array {
  return Int32Array.from(lines, (line) => {
    const known = ids.get(line) ?? ids.size;
    ids.set(line, known);
    return known;
  });
}

/**
 * Myers' greedy search ("An O(ND) Difference Algorithm", 1986). Entry d of the result holds, for
 * each diagonal from -d to d, how far into `old` d edits can reach; the last round is left out
 * because it ends at the end of both texts. Undefined when the texts are too different.
 */
function searchEdits(old: Int32Array, next: Int32Array): Int32Array[] | undefined {
  const limit = Math.min(old.length + next.length, MAX_EDITS);
  const middle = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const rounds: Int32Array[] = [];
  let steps = 0;
  for (let edits = 0; edits <= limit; edits += 1) {
    for (let k = -edits; k <= edits; k += 2) {
      const left = furthest[middle + k - 1] ?? 0;
      const right = furthest[middle + k + 1] ?? 0;
      const from = k === -edits || (k !== edits && left < right) ? right : left + 1;
      let x = from;
      while (x < old.length && x - k < next.length && old[x] === next[x - k]) x += 1;
      furthest[middle + k] = x;
      steps += x - from + 1;
      if (x >= old.length && x - k >= next.length) return rounds;
    }
    if (steps > MAX_STEPS) return undefined;
    rounds.push(furthest.slice(middle - edits, middle + edits + 1));
  }
  return undefined;
}
