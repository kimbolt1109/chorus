import {
  compileScenarioMatch,
  type ReplayStep,
  type ScenarioEntry,
  type ScenarioInput,
} from "./scenarios.js";

/**
 * First entry whose case-insensitive pattern matches the user's text, or, for entries flagged
 * matchesRole, the session's role prompt. List order decides ties.
 */
export function findScenario(
  entries: readonly ScenarioEntry[],
  text: string,
  role: string | null = null,
): ScenarioEntry | undefined {
  return entries.find((entry) => {
    const pattern = compileScenarioMatch(entry.match);
    if (pattern.test(text)) return true;
    return entry.matchesRole === true && role !== null && pattern.test(role);
  });
}

/** The steps one turn plays: static steps are copied, derived steps are built from the input. */
export function planScenario(entry: ScenarioEntry, input: ScenarioInput): ReplayStep[] {
  return typeof entry.steps === "function" ? entry.steps(input) : [...entry.steps];
}
