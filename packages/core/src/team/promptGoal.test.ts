import { describe, expect, it } from "vitest";

import { issues, result, task } from "./prompts.fixtures.js";
import {
  buildFixPrompt,
  buildJudgePrompt,
  buildReviewerPrompt,
  buildWorkerPrompt,
} from "./prompts.js";

const CONSTRAINT = "Never change the public schema of queue.db.";
const GOAL = `Add offline mode to the sync engine.\n\nRules:\n- ${CONSTRAINT}`;

const REVIEWED = task(1);
const PLAN_SUMMARY = "Build the feature in small steps.";

/** Each prompt the run sends to an agent that acts on one task, built for a given goal. */
function promptsFor(goal: string): Array<[role: string, prompt: string]> {
  return [
    [
      "worker",
      buildWorkerPrompt({
        task: REVIEWED,
        goal,
        planSummary: PLAN_SUMMARY,
        dependencies: [],
        checkCommand: null,
        variant: null,
      }),
    ],
    [
      "reviewer",
      buildReviewerPrompt({
        goal,
        task: REVIEWED,
        result: result(),
        baseRef: "abc1234",
        round: 1,
        previousIssues: [],
        checkOutput: null,
        passScore: 80,
      }),
    ],
    [
      "judge",
      buildJudgePrompt({
        goal,
        task: REVIEWED,
        mode: "best_of_n",
        candidates: [
          { label: "A", result: result(), diffStat: "" },
          { label: "B", result: result(), diffStat: "" },
        ],
      }),
    ],
    ["fix", buildFixPrompt({ goal, task: REVIEWED, issues: issues(), round: 1, maxRounds: 3 })],
  ];
}

const occurrences = (prompt: string, text: string): number => prompt.split(text).length - 1;

describe("the run's goal in every prompt", () => {
  it("carries the goal word for word, once, to each agent", () => {
    for (const [role, prompt] of promptsFor(GOAL)) {
      expect(prompt, role).toContain(GOAL);
      expect(occurrences(prompt, CONSTRAINT), role).toBe(1);
    }
  });

  it("does not cut a long goal short", () => {
    const goal = `${"Keep the sync engine usable offline. ".repeat(600)}${CONSTRAINT}`;
    for (const [role, prompt] of promptsFor(goal)) expect(prompt, role).toContain(goal);
  });

  it("keeps a goal that holds a code fence whole", () => {
    const goal = `Keep this shape:\n\`\`\`ts\ntype Job = { id: string };\n\`\`\`\n${CONSTRAINT}`;
    for (const [role, prompt] of promptsFor(goal)) expect(prompt, role).toContain(goal);
  });

  it("says the goal's limits bind the work, not that the goal is only background", () => {
    for (const [role, prompt] of promptsFor(GOAL)) {
      expect(prompt, role).toMatch(/limit or rule it states/);
      expect(prompt, role).not.toContain("context only");
    }
  });

  it("does not send a worker the goal twice when the plan has no summary of its own", () => {
    const prompt = buildWorkerPrompt({
      task: REVIEWED,
      goal: GOAL,
      planSummary: GOAL,
      dependencies: [],
      checkCommand: null,
      variant: null,
    });
    expect(occurrences(prompt, CONSTRAINT)).toBe(1);
    expect(prompt).not.toContain("Plan summary:");
  });
});

describe("buildFixPrompt restates the task", () => {
  it("names the task, its brief and every acceptance item", () => {
    const prompt = buildFixPrompt({
      goal: GOAL,
      task: REVIEWED,
      issues: issues(),
      round: 2,
      maxRounds: 3,
    });
    expect(prompt).toContain("Task task-1: Task number 1");
    expect(prompt).toContain(REVIEWED.brief);
    expect(prompt).toContain("Acceptance criteria:");
    for (const item of REVIEWED.acceptance) expect(prompt).toContain(item);
  });
});
