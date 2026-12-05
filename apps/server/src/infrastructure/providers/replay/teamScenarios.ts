import { judgeReply, planReply, resultReply, verdictReply } from "./teamReplies.js";
import { extractFirstLabel, extractGoal, extractTaskId } from "./teamPromptReader.js";
import type { ReplayStep, ScenarioEntry } from "./scenarios.js";

const RESULT_FALLBACK_TASK = "result";

function replyWith(text: string): ReplayStep[] {
  return [{ type: "text", text }];
}

/** A worker writes its task's file under the workspace, then reports it as a result block. */
function resultSteps(taskId: string): ReplayStep[] {
  return [
    { type: "file_change", path: `${taskId}.txt`, content: `Replay output for task ${taskId}.\n` },
    { type: "text", text: resultReply(taskId) },
  ];
}

/**
 * Team prompts the simulator recognises by their block tag. Order matters only where one prompt
 * could mention another tag; judge comes first because candidate results sit inside its prompt.
 */
export const TEAM_SCENARIOS: readonly ScenarioEntry[] = [
  {
    id: "team-judge",
    title: "Team judge block",
    match: "chorus-judge",
    steps: ({ text }) => replyWith(judgeReply(extractFirstLabel(text) ?? "A")),
  },
  {
    id: "team-verdict",
    title: "Team reviewer verdict",
    match: "chorus-verdict",
    steps: () => replyWith(verdictReply()),
  },
  {
    id: "team-result",
    title: "Team worker result",
    match: "chorus-result",
    steps: ({ text }) => resultSteps(extractTaskId(text) ?? RESULT_FALLBACK_TASK),
  },
  {
    id: "team-plan",
    title: "Team plan",
    match: "chorus-plan",
    steps: ({ text }) => replyWith(planReply(extractGoal(text))),
  },
];
