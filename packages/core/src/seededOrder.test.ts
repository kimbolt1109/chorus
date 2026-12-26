import { describe, expect, it } from "vitest";

import { orderBySeed } from "./seededOrder.js";

const LABELS = ["A", "B", "C", "D"];
const order = (seed: string, labels: readonly string[] = LABELS) =>
  orderBySeed(labels, seed, (label) => label).join("");

describe("orderBySeed", () => {
  it("gives the same order for the same seed, however the items arrive", () => {
    for (let n = 0; n < 200; n += 1) {
      const seed = `council-${n}/1/seat-chair`;
      expect(order(seed)).toBe(order(seed));
      expect(order(seed, ["C", "A", "D", "B"])).toBe(order(seed));
      expect([...order(seed)].sort().join("")).toBe("ABCD");
    }
  });

  it("lets every item lead about equally often", () => {
    const leads = new Map(LABELS.map((label) => [label, 0]));
    for (let n = 0; n < 2000; n += 1) {
      const first = order(`council-${n}/1/seat-verifier`).charAt(0);
      leads.set(first, (leads.get(first) ?? 0) + 1);
    }
    for (const count of leads.values()) {
      expect(count).toBeGreaterThan(400);
      expect(count).toBeLessThan(600);
    }
  });
});
