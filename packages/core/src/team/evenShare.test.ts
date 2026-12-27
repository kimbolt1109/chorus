import { describe, expect, it } from "vitest";

import { endOfText, evenShare, startOfText } from "./evenShare.js";

/** A small seeded generator, so that a failure can be repeated. */
function random(seed: number) {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % below;
  };
}

describe("evenShare", () => {
  it("leaves everything whole when it fits", () => {
    expect(evenShare([10, 20, 30], 60)).toBe(Infinity);
    expect(evenShare([], 0)).toBe(Infinity);
  });

  it("gives what the short ones leave to the long ones", () => {
    expect(evenShare([10, 100, 100], 110)).toBe(50);
    expect(evenShare([5, 5, 5], 9)).toBe(3);
  });

  it("fills the room to within one unit per text, and never goes past it", () => {
    const next = random(7);
    for (let round = 0; round < 500; round += 1) {
      const sizes = Array.from({ length: 1 + next(30) }, () => next(5_000));
      const room = next(40_000);
      const share = evenShare(sizes, room);
      const used = sizes.reduce((sum, size) => sum + Math.min(size, share), 0);
      expect(used).toBeLessThanOrEqual(room);
      const isCut = sizes.some((size) => size > share);
      if (isCut) expect(room - used).toBeLessThan(sizes.length);
      else expect(used).toBe(sizes.reduce((sum, size) => sum + size, 0));
    }
  });
});

describe("shortening a text", () => {
  it("keeps its start and says how much is missing", () => {
    expect(startOfText("abcdef", 6)).toBe("abcdef");
    expect(startOfText("abcdef", 2)).toBe("ab (4 more characters left out)");
  });

  it("keeps its end, from the start of a line or word", () => {
    expect(endOfText(" short ", 10)).toBe("short");
    const text = `${"x".repeat(40)}\nLEFT: the totals line and the footer`;
    expect(endOfText(text, 40)).toBe("(start left out) LEFT: the totals line and the footer");
    expect(endOfText(`first ${"y".repeat(30)}`, 20)).toBe(`(start left out) ${"y".repeat(20)}`);
  });
});
