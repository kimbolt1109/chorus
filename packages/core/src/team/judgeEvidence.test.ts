import { describe, expect, it } from "vitest";

import { eligibleWinners, seededOrder } from "./judgeEvidence.js";

const LABELS = ["A", "B", "C"];
const order = (seed: string) => seededOrder(LABELS, seed, (label) => label);

describe("seededOrder", () => {
  it("gives one seed one order that holds every item once", () => {
    expect(order("seed-1")).toEqual(order("seed-1"));
    expect([...order("seed-1")].sort()).toEqual(LABELS);
  });

  it("puts every item first for some seed", () => {
    const firsts = new Set(Array.from({ length: 60 }, (_, i) => order(`seed-${i}`)[0]));
    expect([...firsts].sort()).toEqual(LABELS);
  });

  it("does not depend on the order the items arrive in", () => {
    expect(seededOrder(["C", "A", "B"], "seed-7", (label) => label)).toEqual(order("seed-7"));
  });
});

describe("eligibleWinners", () => {
  const outcome = (label: string, checkPassed: boolean | null, changed = true) => ({
    label,
    checkPassed,
    changed,
  });
  const needsChange = { needsChange: true };

  it("drops a failing candidate when another passes the same check", () => {
    expect(eligibleWinners([outcome("A", false), outcome("B", true)], needsChange)).toEqual(["B"]);
  });

  it("keeps every candidate when none passes, or none was checked", () => {
    expect(eligibleWinners([outcome("A", false), outcome("B", false)], needsChange)).toEqual([
      "A",
      "B",
    ]);
    expect(eligibleWinners([outcome("A", null), outcome("B", null)], needsChange)).toEqual([
      "A",
      "B",
    ]);
  });

  it("rules nothing out for a failure the starting commit already has", () => {
    const outcomes = [{ ...outcome("A", false), failedBefore: true }, outcome("B", true)];
    expect(eligibleWinners(outcomes, needsChange)).toEqual(["A", "B"]);
    const broke = { ...outcome("C", false), failedBefore: false };
    expect(eligibleWinners([...outcomes, broke], needsChange)).toEqual(["A", "B"]);
  });

  it("does not let an attempt that changed nothing shut out real work by passing", () => {
    const outcomes = [outcome("A", true, false), outcome("B", false)];
    expect(eligibleWinners(outcomes, needsChange)).toEqual(["B"]);
    expect(eligibleWinners(outcomes, { needsChange: false })).toEqual(["A"]);
  });

  it("keeps every candidate when none changed anything", () => {
    const outcomes = [outcome("A", true, false), outcome("B", true, false)];
    expect(eligibleWinners(outcomes, needsChange)).toEqual(["A", "B"]);
  });
});
