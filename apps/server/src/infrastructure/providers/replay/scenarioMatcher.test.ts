import { describe, expect, it } from "vitest";

import { findScenario, planScenario } from "./scenarioMatcher.js";
import type { ScenarioEntry } from "./scenarios.js";

const GREET: ScenarioEntry = {
  id: "greet",
  title: "Greet",
  match: "^hello",
  steps: [{ type: "text", text: "hi" }],
};

const CATCH_ALL: ScenarioEntry = {
  id: "any",
  title: "Any",
  match: ".*",
  steps: [{ type: "text", text: "fallback" }],
};

describe("findScenario", () => {
  it("matches case-insensitively", () => {
    expect(findScenario([GREET], "HELLO there")?.id).toBe("greet");
  });

  it("returns the first matching entry in list order", () => {
    expect(findScenario([GREET, CATCH_ALL], "hello")?.id).toBe("greet");
    expect(findScenario([CATCH_ALL, GREET], "hello")?.id).toBe("any");
  });

  it("returns undefined when nothing matches", () => {
    expect(findScenario([GREET], "goodbye")).toBeUndefined();
  });
});

describe("planScenario", () => {
  it("copies static steps so the caller cannot change the scenario", () => {
    const steps = planScenario(GREET, { text: "hello", now: "2026-12-06T12:00:00.000Z" });
    expect(steps).toEqual(GREET.steps);
    expect(steps).not.toBe(GREET.steps);
  });

  it("builds derived steps from the turn input", () => {
    const derived: ScenarioEntry = {
      id: "echo-input",
      title: "Echo input",
      match: "echo",
      steps: ({ text }) => [{ type: "text", text: `you said ${text}` }],
    };
    expect(planScenario(derived, { text: "echo me", now: "2026-12-06T12:00:00.000Z" })).toEqual([
      { type: "text", text: "you said echo me" },
    ]);
  });
});
