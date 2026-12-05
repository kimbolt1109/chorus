function normalizeArea(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
}

/** True when `inner` is `outer` or sits below it; an empty `outer` is the repository root. */
function isWithin(inner: string, outer: string): boolean {
  return outer === "" || inner === outer || inner.startsWith(`${outer}/`);
}

/** Two tasks conflict when any path of one is, contains or lies inside any path of the other. */
export function areasOverlap(first: string[], second: string[]): boolean {
  const left = first.map(normalizeArea);
  const right = second.map(normalizeArea);
  return left.some((a) => right.some((b) => isWithin(a, b) || isWithin(b, a)));
}
