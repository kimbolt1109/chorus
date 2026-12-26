import {
  buildConductorPrompt,
  buildFixPrompt,
  buildJudgePrompt,
  buildReviewerPrompt,
  buildSummaryPrompt,
  buildWorkerPrompt,
  type PlannedTask,
  type TaskResult,
} from "@chorus/core";

/**
 * Team prompts built by the same core builders the team runner uses, so a drift in the prompt
 * format breaks these tests instead of slipping past a hand-written imitation.
 */

export const GOAL = "Add retries to the sync command";

export const OUTLINE_TASK: PlannedTask = {
  id: "outline",
  title: "Outline the change",
  brief: "Outline how to deliver this goal in outline.txt.",
  dependsOn: [],
  area: ["outline.txt"],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["outline.txt exists in the working directory"],
};

export const VERIFY_TASK: PlannedTask = {
  id: "verify",
  title: "Verify the outline",
  brief: "Check outline.txt against the goal and record the check in verify.txt.",
  dependsOn: ["outline"],
  area: ["verify.txt"],
  kind: "test",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["verify.txt exists in the working directory"],
};

const RESULT: TaskResult = {
  summary: "Outlined the change.",
  filesChanged: ["outline.txt"],
  checks: [],
  openQuestions: [],
};

const ROSTER = [{ label: "claude-a", ref: { profileId: "replay-test", model: "replay-fast" } }];

export function conductorPrompt(): string {
  return buildConductorPrompt({
    goal: GOAL,
    projectName: "demo",
    checkCommand: "pnpm run test",
    feedback: [],
    previousPlan: null,
    roster: ROSTER,
  });
}

export function workerPrompt(task: PlannedTask): string {
  return buildWorkerPrompt({
    task,
    goal: GOAL,
    planSummary: "Two tasks: outline, then verify.",
    dependencies: [],
    checkCommand: null,
    variant: null,
  });
}

export function reviewerPrompt(): string {
  return buildReviewerPrompt({
    goal: GOAL,
    task: OUTLINE_TASK,
    result: RESULT,
    baseRef: "main",
    round: 1,
    previousIssues: [],
    checkOutput: null,
    passScore: 80,
  });
}

export function fixPrompt(): string {
  return buildFixPrompt({
    goal: GOAL,
    task: OUTLINE_TASK,
    issues: [{ severity: "major", description: "outline.txt does not state the retry rule" }],
    round: 2,
    maxRounds: 3,
  });
}

export function judgePrompt(): string {
  return buildJudgePrompt({
    goal: GOAL,
    task: OUTLINE_TASK,
    mode: "best_of_n",
    candidates: [
      { label: "claude-a", result: RESULT, diffStat: "" },
      { label: "codex-b", result: RESULT, diffStat: "" },
    ],
  });
}

export function summaryPrompt(): string {
  return buildSummaryPrompt({
    goal: GOAL,
    tasks: [{ title: OUTLINE_TASK.title, status: "merged", summary: RESULT.summary }],
    checkOutput: null,
  });
}
