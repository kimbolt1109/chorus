import {
  compileScenarioMatch,
  type ReplayStep,
  type ScenarioEntry,
  type ScenarioInput,
} from "./scenarios.js";

/** First entry whose case-insensitive pattern matches the user's text; list order decides ties. */
export function findScenario(
  entries: readonly ScenarioEntry[],
  text: string,
): ScenarioEntry | undefined {
  return entries.find((entry) => compileScenarioMatch(entry.match).test(text));
}

/** The steps one turn plays: static steps are copied, derived steps are built from the input. */
export function planScenario(entry: ScenarioEntry, input: ScenarioInput): ReplayStep[] {
  return typeof entry.steps === "function" ? entry.steps(input) : [...entry.steps];
}
