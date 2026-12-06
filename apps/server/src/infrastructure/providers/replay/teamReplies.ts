import type { TeamBlockTag, TeamPlan } from "@chorus/core";

const SUMMARY_MAX = 180;
const TITLE_MAX = 120;
const BRIEF_MAX = 20_000;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

function subjectOf(goal: string): string {
  return goal.trim() === "" ? "the team goal" : goal.trim();
}

/** Two tasks, the second depending on the first, with non-overlapping areas. Same goal, same plan. */
export function buildTeamPlan(goal: string): TeamPlan {
  const subject = subjectOf(goal);
  return {
    summary: `Replay plan for: ${clip(subject, SUMMARY_MAX)}`,
    tasks: [
      {
        id: "outline",
        title: clip("Outline the change", TITLE_MAX),
        brief: clip(`Outline how to deliver this goal in outline.txt: ${subject}`, BRIEF_MAX),
        dependsOn: [],
        area: ["outline.txt"],
        kind: "implement",
        difficulty: "easy",
        topology: "solo",
        acceptance: ["outline.txt exists in the working directory"],
      },
      {
        id: "verify",
        title: clip("Verify the outline", TITLE_MAX),
        brief: clip(
          `Check outline.txt against the goal and record the check in verify.txt: ${subject}`,
          BRIEF_MAX,
        ),
        dependsOn: ["outline"],
        area: ["verify.txt"],
        kind: "test",
        difficulty: "easy",
        topology: "solo",
        acceptance: ["verify.txt exists in the working directory"],
      },
    ],
    risks: ["Replay output is scripted, so nothing here was checked against a real model."],
  };
}

/**
 * A fenced block whose fence is longer than any backtick run in the JSON body, so the body can
 * never close the fence early.
 */
export function fencedBlock(tag: TeamBlockTag, value: unknown): string {
  const body = JSON.stringify(value, null, 2);
  const longestRun = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}${tag}\n${body}\n${fence}`;
}

export function planReply(goal: string): string {
  const plan = buildTeamPlan(goal);
  return [
    `I split the goal into ${plan.tasks.length} tasks with a clear order.`,
    fencedBlock("chorus-plan", plan),
  ].join("\n\n");
}

function workerResultBlock(taskId: string, action: string): string {
  return fencedBlock("chorus-result", {
    summary: `${action} ${taskId}.txt as the scripted output of task ${taskId}.`,
    filesChanged: [`${taskId}.txt`],
    checks: [],
    openQuestions: [],
  });
}

export function resultReply(taskId: string): string {
  return [`Wrote ${taskId}.txt in the working directory.`, workerResultBlock(taskId, "Wrote")].join(
    "\n\n",
  );
}

/** The reply to a review round: the same task file, rewritten with the fixes applied. */
export function fixReply(taskId: string): string {
  return [
    `Applied the review fixes to ${taskId}.txt.`,
    workerResultBlock(taskId, "Applied the review fixes to"),
  ].join("\n\n");
}

/** Markdown only, no block: the summary the user reads before approving a finished team run. */
export function summaryReply(goal: string): string {
  return [
    "## What changed",
    `Replay summary for: ${clip(subjectOf(goal), SUMMARY_MAX)}. The scripted tasks wrote their files in the working directory.`,
    "## What was verified",
    "Nothing was checked against real code: the replay provider only runs scripted output.",
    "## Open risks",
    "Replay output is scripted, so nothing here reflects a real model.",
  ].join("\n\n");
}

export function verdictReply(): string {
  return fencedBlock("chorus-verdict", {
    decision: "pass",
    score: 90,
    summary: "Replay reviewer: every acceptance item is met.",
    issues: [],
  });
}

export function judgeReply(winner: string): string {
  return fencedBlock("chorus-judge", {
    winner,
    reasons: `Replay judge chose ${winner}, the first candidate listed.`,
    synthesis: "Replay judge grafted no ideas from the other candidates.",
  });
}
