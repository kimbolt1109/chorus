import { describe, expect, it } from "vitest";

import { BUILTIN_SCENARIOS, ECHO_SCENARIO } from "./builtinScenarios.js";
import { findScenario } from "./scenarioMatcher.js";
import type { ScenarioInput } from "./scenarios.js";

const SAMPLE_NOW = "2026-12-06T12:00:00.000Z";

function inputOf(text: string): ScenarioInput {
  return { text, now: SAMPLE_NOW, role: null, memory: { lastTaskId: null } };
}

describe("built-in scenario matching", () => {
  it.each([
    ["show me everything", "show-everything"],
    ["  SHOW ME EVERYTHING please", "show-everything"],
    ["usage limit", "usage-limit"],
    ["  Usage Limit ", "usage-limit"],
    ["fail", "fail"],
    ["chorus-plan", "team-plan"],
    ["chorus-result", "team-result"],
    ["chorus-verdict", "team-verdict"],
    ["chorus-judge", "team-judge"],
    ["A reviewer found problems with your work on this task (review round 2 of 3).", "team-fix"],
    ["The team has finished. Write the summary the user reads.", "team-summary"],
  ])("routes %j to %s", (text, scenarioId) => {
    expect(findScenario(BUILTIN_SCENARIOS, text)?.id).toBe(scenarioId);
  });

  it("routes a plain turn to a team scenario when the role prompt names a block", () => {
    expect(
      findScenario(BUILTIN_SCENARIOS, "hello", "Answer with a chorus-verdict block.")?.id,
    ).toBe("team-verdict");
  });

  it("does not route a plain turn on a role prompt that names no team block", () => {
    expect(findScenario(BUILTIN_SCENARIOS, "hello", "You are a careful reviewer.")?.id).toBe(
      ECHO_SCENARIO.id,
    );
  });

  it("falls back to the echo scenario for ordinary text", () => {
    expect(findScenario(BUILTIN_SCENARIOS, "please fail")?.id).toBe(ECHO_SCENARIO.id);
    expect(findScenario(BUILTIN_SCENARIOS, "hello")?.id).toBe("echo");
  });

  it("quotes the user's text line by line in the echo reply", () => {
    const steps =
      typeof ECHO_SCENARIO.steps === "function" ? ECHO_SCENARIO.steps(inputOf("one\ntwo")) : [];
    expect(steps).toEqual([{ type: "text", text: "Replay echo. You wrote:\n\n> one\n> two" }]);
  });

  it("ends a usage-limit scenario with a reset five hours after the turn started", () => {
    const usage = BUILTIN_SCENARIOS.find((entry) => entry.id === "usage-limit");
    const steps = typeof usage?.steps === "function" ? usage.steps(inputOf("usage limit")) : [];
    expect(steps.at(-1)).toEqual({ type: "usage_limit", resetsAt: "2026-12-06T17:00:00.000Z" });
  });
});
