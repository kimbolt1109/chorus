/**
 * The text-bearing rows a find search walks, in transcript order: the owner's message, the
 * agent's prose, the work-log line and each step row under it (`.tool__row` is the verb, target
 * and meta of one step, so a step is one match), the chip of each changed file, a resolved
 * approval, notices, the plan and the todo list.
 */
export const FINDABLE_SELECTOR = [
  ".user-msg",
  ".turn--agent .turn__body",
  ".worklog",
  ".tool__row",
  ".editcard .thread-chip--mono",
  ".resolved",
  ".notice",
  ".card__body",
  ".todo__text",
].join(", ");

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

/** Clears the current-match attribute from a previously highlighted element. */
export function clearMatchHighlight(element: HTMLElement | null | undefined): void {
  element?.removeAttribute("data-find-current");
}

/**
 * Marks one match as current and clears the marker from the previous one. It
 * scrolls the match into view unless `scroll` is false (a live refresh must not
 * move the page under the reader).
 */
export function highlightMatch(
  matches: readonly HTMLElement[],
  index: number,
  previous: number,
  scroll = true,
): HTMLElement | null {
  clearMatchHighlight(matches[previous]);
  const target = matches[index];
  if (target === undefined) return null;
  target.setAttribute("data-find-current", "true");
  if (scroll && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "center" });
  }
  return target;
}
