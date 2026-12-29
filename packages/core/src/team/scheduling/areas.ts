/**
 * Paths compare by folder segments, case-insensitively because the target is Windows: slashes of
 * either kind are equal, repeated and trailing ones vanish, and "." segments (so "./") are dropped.
 * A glob claims the whole folder above its first wildcard. What remains is empty for the root.
 */
function normalizeArea(path: string): string {
  const segments = path
    .replaceAll("\\", "/")
    .toLowerCase()
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  const wildcard = segments.findIndex((segment) => /[*?{]/.test(segment));
  return (wildcard === -1 ? segments : segments.slice(0, wildcard)).join("/");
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
