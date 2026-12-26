import { describe, expect, it } from "vitest";

import { changedLines } from "./lineDiff.js";

function marks(before: string, after: string): { removed: string; added: string } {
  const [old, next] = [[...before], [...after]];
  const changes = changedLines(old, next);
  return {
    removed: old.filter((_line, index) => changes.removed[index] === 1).join(""),
    added: next.filter((_line, index) => changes.added[index] === 1).join(""),
  };
}

describe("changedLines", () => {
  it("marks only the lines that differ", () => {
    expect(marks("abcdef", "abXdef")).toEqual({ removed: "c", added: "X" });
    expect(marks("abcdef", "abcdef")).toEqual({ removed: "", added: "" });
    expect(marks("", "ab")).toEqual({ removed: "", added: "ab" });
    expect(marks("ab", "")).toEqual({ removed: "ab", added: "" });
  });

  it("finds the shortest edit between two separate changes", () => {
    expect(marks("abcabba", "cbabac").removed).toHaveLength(3);
    expect(marks("abcabba", "cbabac").added).toHaveLength(2);
    expect(marks("1a2b3c4d5", "1A2b3C4d5")).toEqual({ removed: "ac", added: "AC" });
  });

  it("replaces the whole middle when the two sides have too little in common", () => {
    const old = ["same", ...Array.from({ length: 3000 }, (_, index) => `old ${index}`), "end"];
    const next = ["same", ...Array.from({ length: 3000 }, (_, index) => `new ${index}`), "end"];
    old[1500] = next[1500] = "shared";
    const changes = changedLines(old, next);
    expect(changes.removed.filter((mark) => mark === 1)).toHaveLength(3000);
    expect(changes.added.filter((mark) => mark === 1)).toHaveLength(3000);
    expect([changes.removed[0], changes.removed[3001]]).toEqual([0, 0]);
  });
});
