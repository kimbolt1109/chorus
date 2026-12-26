/** FNV-1a with a final avalanche step, so keys that differ in one character spread apart. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/**
 * The items in an order that depends only on the seed and their keys, so what a judge read first can
 * be rebuilt from the stored seed.
 */
export function seededOrder<Item>(
  items: readonly Item[],
  seed: string,
  keyOf: (item: Item) => string,
): Item[] {
  const rank = (item: Item): number => hashOf(`${seed}\n${keyOf(item)}`);
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export interface CandidateOutcome {
  label: string;
  /** False when the attempt left no change. */
  changed: boolean;
  /** Uriel's own check on the attempt; null when it did not run. */
  checkPassed: boolean | null;
  /** True when its failure is the one the commit it started from already has. */
  failedBefore?: boolean;
}

/**
 * The labels a judge may pick, decided by what Uriel saw for itself. An implementation with no
 * change cannot beat real work. A failing check counts against an attempt only when another one
 * passes it here and the failure is not the starting commit's own, so a broken environment or a red
 * base rules out nothing.
 */
export function eligibleWinners(
  outcomes: readonly CandidateOutcome[],
  options: { needsChange: boolean },
): string[] {
  const changed = outcomes.filter((outcome) => outcome.changed);
  const worked = options.needsChange && changed.length > 0 ? changed : outcomes;
  const passing = worked.filter((outcome) => outcome.checkPassed === true);
  const kept =
    passing.length > 0
      ? worked.filter((outcome) => outcome.checkPassed !== false || outcome.failedBefore === true)
      : worked;
  return kept.map((outcome) => outcome.label);
}
