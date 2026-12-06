import { describe, expect, it } from "vitest";

import { findScenario, planScenario } from "./scenarioMatcher.js";
import type { ScenarioEntry, ScenarioInput } from "./scenarios.js";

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

const ROLE_ROUTED: ScenarioEntry = {
  id: "role-routed",
  title: "Role routed",
  match: "chorus-verdict",
  matchesRole: true,
  steps: [{ type: "text", text: "verdict" }],
};

const TEXT_ONLY: ScenarioEntry = {
  id: "text-only",
  title: "Text only",
  match: "chorus-verdict",
  steps: [{ type: "text", text: "verdict" }],
};

function inputOf(overrides: Partial<ScenarioInput>): ScenarioInput {
  return {
    text: "hello",
    now: "2026-12-06T12:00:00.000Z",
    role: null,
    memory: { lastTaskId: null },
    ...overrides,
  };
}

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

  it("routes a turn by the role prompt when the entry opts in to roles", () => {
    expect(findScenario([ROLE_ROUTED], "no block here", "reply with a chorus-verdict")?.id).toBe(
      "role-routed",
    );
  });

  it("ignores the role prompt for entries that do not opt in", () => {
    expect(
      findScenario([TEXT_ONLY], "no block here", "reply with a chorus-verdict"),
    ).toBeUndefined();
  });

  it("still matches the user's text when a role prompt is present", () => {
    expect(findScenario([GREET], "hello", "a reviewer role")?.id).toBe("greet");
  });
});

describe("planScenario", () => {
  it("copies static steps so the caller cannot change the scenario", () => {
    const steps = planScenario(GREET, inputOf({}));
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
    expect(planScenario(derived, inputOf({ text: "echo me" }))).toEqual([
      { type: "text", text: "you said echo me" },
    ]);
  });

  it("hands derived steps the session role and memory", () => {
    const remembering: ScenarioEntry = {
      id: "remember",
      title: "Remember",
      match: "remember",
      steps: ({ role, memory }) => [
        { type: "text", text: `${role ?? "none"}/${memory.lastTaskId ?? "-"}` },
      ],
    };
    expect(
      planScenario(remembering, inputOf({ role: "reviewer", memory: { lastTaskId: "outline" } })),
    ).toEqual([{ type: "text", text: "reviewer/outline" }]);
  });
});
