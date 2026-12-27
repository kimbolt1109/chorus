/** Small deterministic PRNG (mulberry32) so a failing case can be replayed from its seed. */
export function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const chance = (probability: number): boolean => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error("cannot pick from an empty list");
    return item;
  };
  const subset = <T>(items: readonly T[], min: number): T[] => {
    const chosen = items.filter(() => chance(0.5));
    while (chosen.length < min) chosen.push(pick(items));
    return chosen;
  };
  return { int, chance, pick, subset };
}

export type Random = ReturnType<typeof createRandom>;
