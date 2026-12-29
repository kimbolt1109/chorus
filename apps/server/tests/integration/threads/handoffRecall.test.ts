import { describe, expect, it, vi } from "vitest";

import { withThreadHandoff } from "@/domain/threads/threadHandoff.js";
import { generateHistory, type FactKind } from "@tests/support/generatedHistory.js";

vi.setConfig({ testTimeout: 60_000 });

const SEEDS = [1, 2, 3];

/** What three generated threads of this length hand on, counted over all of them. */
function measure(turns: number) {
  const totals = { rule: [0, 0], path: [0, 0], todo: [0, 0], failing: [0, 0] };
  let longest = 0;
  for (const seed of SEEDS) {
    const { store, thread, recall } = generateHistory(turns, seed * 1_000 + turns);
    const input = { text: "continue", attachments: [] };
    const { text } = withThreadHandoff(store, thread, "run-now", input);
    longest = Math.max(longest, text.length);
    for (const kind of Object.keys(totals) as FactKind[]) {
      const { found, planted } = recall(text, kind);
      totals[kind][0]! += found;
      totals[kind][1]! += planted;
    }
  }
  return { ...totals, longest };
}

describe("what a handoff keeps of a thread", () => {
  it("holds the whole state of a short one", () => {
    const { rule, path, todo, failing, longest } = measure(10);
    expect(rule[0]).toBe(rule[1]);
    expect(path[0]).toBe(path[1]);
    expect(todo).toEqual([3, 3]);
    expect(failing).toEqual([3, 3]);
    expect(longest).toBeLessThanOrEqual(17_500);
  });

  it("adds the state of a long one without giving up the owner's rules for it", () => {
    const { rule, path, todo, failing, longest } = measure(100);
    // Messages alone, before the state was added, kept 20 of these 39 rules and no path at all.
    expect(rule[0]).toBeGreaterThanOrEqual(20);
    expect(path[0]! / path[1]!).toBeGreaterThan(0.8);
    expect(todo).toEqual([3, 3]);
    expect(failing).toEqual([3, 3]);
    expect(longest).toBeLessThanOrEqual(17_500);
  });

  it("reads everything that happened only in the newest turns, however long the thread is", () => {
    const { store, thread } = generateHistory(100, 1);
    const read = vi.spyOn(store, "listItems");
    withThreadHandoff(store, thread, "run-now", { text: "continue", attachments: [] });
    expect(read.mock.calls.flatMap(([runIds]) => runIds)).toHaveLength(20);
  });
});
