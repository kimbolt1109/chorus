import { describe, expect, it } from "vitest";

import { BUILTIN_SCENARIOS, ECHO_SCENARIO } from "./builtinScenarios.js";
import { findScenario } from "./scenarioMatcher.js";

const SAMPLE_NOW = "2026-12-06T12:00:00.000Z";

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
  ])("routes %j to %s", (text, scenarioId) => {
    expect(findScenario(BUILTIN_SCENARIOS, text)?.id).toBe(scenarioId);
  });

  it("falls back to the echo scenario for ordinary text", () => {
    expect(findScenario(BUILTIN_SCENARIOS, "please fail")?.id).toBe(ECHO_SCENARIO.id);
    expect(findScenario(BUILTIN_SCENARIOS, "hello")?.id).toBe("echo");
  });

  it("quotes the user's text line by line in the echo reply", () => {
    const steps =
      typeof ECHO_SCENARIO.steps === "function"
        ? ECHO_SCENARIO.steps({ text: "one\ntwo", now: SAMPLE_NOW })
        : [];
    expect(steps).toEqual([{ type: "text", text: "Replay echo. You wrote:\n\n> one\n> two" }]);
  });

  it("ends a usage-limit scenario with a reset five hours after the turn started", () => {
    const usage = BUILTIN_SCENARIOS.find((entry) => entry.id === "usage-limit");
    const steps =
      typeof usage?.steps === "function"
        ? usage.steps({ text: "usage limit", now: SAMPLE_NOW })
        : [];
    expect(steps.at(-1)).toEqual({ type: "usage_limit", resetsAt: "2026-12-06T17:00:00.000Z" });
  });
});
