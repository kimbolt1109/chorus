/** FNV-1a with a final mix, because the plain hash's lowest bit follows the last character. */
export function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x45d9f3b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Shuffles repeatably: the order depends on the seed and each item's key, never on the order the
 * items arrive in. The same seed gives the same order, so what a reader was shown can be rebuilt.
 */
export function orderBySeed<T>(items: readonly T[], seed: string, keyOf: (item: T) => string): T[] {
  const rank = (item: T): number => hashText(`${seed}:${keyOf(item)}`);
  return [...items].sort((a, b) => rank(a) - rank(b) || keyOf(a).localeCompare(keyOf(b)));
}
