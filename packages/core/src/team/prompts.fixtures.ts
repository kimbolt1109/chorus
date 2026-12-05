import type { PlannedTask, ReviewIssue, TaskResult, TeamPlan } from "./teamPlan.js";

export const MAX_PROMPT_CHARS = 16_000;

export function task(index: number, overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id: `task-${index}`,
    title: `Task number ${index}`,
    brief: `Implement part ${index} of the feature. Touch only the files in the area. ${"Keep the change small and tested. ".repeat(12)}`,
    dependsOn: index > 1 ? [`task-${index - 1}`] : [],
    area: [`src/part${index}.ts`, `src/part${index}.test.ts`],
    kind: "implement",
    difficulty: "medium",
    topology: "solo",
    acceptance: [
      `Part ${index} handles the empty input`,
      `Part ${index} rejects a negative number`,
      `Part ${index} has a unit test for each branch`,
    ],
    ...overrides,
  };
}

export function plan(count: number): TeamPlan {
  return {
    summary: "Build the feature in small steps.",
    tasks: Array.from({ length: count }, (_, i) => task(i + 1)),
    risks: ["The migration might be slow"],
  };
}

export function result(summary = "Implemented the part and its tests."): TaskResult {
  return {
    summary,
    filesChanged: ["src/part1.ts", "src/part1.test.ts"],
    checks: [{ command: "pnpm test", passed: true, note: "12 passed" }],
    openQuestions: ["Should the limit be configurable?"],
  };
}

export function issues(): ReviewIssue[] {
  return [
    { severity: "nit", description: "Rename the helper" },
    { severity: "minor", file: "src/part1.ts", description: "Magic number" },
    { severity: "blocker", file: "src/part1.ts", line: 12, description: "Crashes on empty input" },
    { severity: "major", description: "No test for the error path" },
    { severity: "blocker", description: "Second blocker" },
  ];
}

export const checkOutput = {
  command: "pnpm test",
  passed: false,
  tail: "FAIL part1.test.ts\n1 failed",
};
