/** The text-bearing rows a find search walks, in transcript order. */
export const FINDABLE_SELECTOR =
  ".user-msg, .turn__body, .tool__target, .tool__verb, .notice, .card__body, .editcard__head, .todo__text";

/** Every transcript row whose text contains `term`, case-insensitively. */
export function findMatches(root: ParentNode | null, term: string): HTMLElement[] {
  const needle = term.trim().toLowerCase();
  if (root === null || needle === "") return [];
  return [...root.querySelectorAll<HTMLElement>(FINDABLE_SELECTOR)].filter((element) =>
    (element.textContent ?? "").toLowerCase().includes(needle),
  );
}

/** Wraps the step index around the match list. */
export function stepMatch(index: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return 0;
  return (index + delta + count) % count;
}

/** "2 of 5" once there are matches, and "No matches" otherwise. */
export function matchLabel(index: number, count: number): string {
  if (count === 0) return "No matches";
  return `${Math.min(index + 1, count)} of ${count}`;
}

/** Marks one match as current and clears the marker from the previous one. */
export function highlightMatch(
  matches: readonly HTMLElement[],
  index: number,
  previous: number,
): void {
  matches[previous]?.removeAttribute("data-find-current");
  const target = matches[index];
  if (target === undefined) return;
  target.setAttribute("data-find-current", "true");
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "center" });
  }
}
