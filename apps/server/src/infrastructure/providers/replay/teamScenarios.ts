import {
  fixReply,
  judgeReply,
  planReply,
  resultReply,
  summaryReply,
  taskFileFor,
  verdictReply,
} from "./teamReplies.js";
import {
  extractFirstLabel,
  extractGoal,
  extractPipelineStageId,
  extractTaskId,
} from "./teamPromptReader.js";
import type { ReplayStep, ScenarioEntry } from "./scenarios.js";

const RESULT_FALLBACK_TASK = "result";

/** Opening line of the review-round prompt; the fix prompt names no task, so the session remembers one. */
const FIX_PROMPT_MARKER = "A reviewer found problems with your work on this task";

function replyWith(text: string): ReplayStep[] {
  return [{ type: "text", text }];
}

/** A worker writes its task's file under the workspace, suffixed by the stage for a pipeline. */
function taskFile(path: string, content: string): ReplayStep {
  return { type: "file_change", path, content };
}

/**
 * Team prompts the simulator recognises by their block tag or fixed wording. Order matters: judge
 * comes first because candidate results sit inside its prompt, and the fix prompt also names the
 * result tag, so it precedes the worker entry. Every entry also matches the role prompt.
 */
export const TEAM_SCENARIOS: readonly ScenarioEntry[] = [
  {
    id: "team-judge",
    title: "Team judge block",
    match: "chorus-judge",
    matchesRole: true,
    steps: ({ text }) => replyWith(judgeReply(extractFirstLabel(text) ?? "A")),
  },
  {
    id: "team-verdict",
    title: "Team reviewer verdict",
    match: "chorus-verdict",
    matchesRole: true,
    steps: () => replyWith(verdictReply()),
  },
  {
    id: "team-fix",
    title: "Team worker fix",
    match: FIX_PROMPT_MARKER,
    matchesRole: true,
    steps: ({ memory }) => {
      const taskId = memory.lastTaskId ?? RESULT_FALLBACK_TASK;
      return [
        taskFile(`${taskId}.txt`, `Replay output for task ${taskId}, after review.\n`),
        { type: "text", text: fixReply(taskId) },
      ];
    },
  },
  {
    id: "team-result",
    title: "Team worker result",
    match: "chorus-result",
    matchesRole: true,
    steps: ({ text, memory }) => {
      const taskId = extractTaskId(text) ?? RESULT_FALLBACK_TASK;
      const stageId = extractPipelineStageId(text) ?? undefined;
      memory.lastTaskId = taskId;
      const label = stageId === undefined ? `task ${taskId}` : `task ${taskId} stage ${stageId}`;
      return [
        taskFile(taskFileFor(taskId, stageId), `Replay output for ${label}.\n`),
        { type: "text", text: resultReply(taskId, stageId) },
      ];
    },
  },
  {
    id: "team-summary",
    title: "Team summary",
    match: "The team has finished",
    matchesRole: true,
    steps: ({ text }) => replyWith(summaryReply(extractGoal(text))),
  },
  {
    id: "team-plan",
    title: "Team plan",
    match: "chorus-plan",
    matchesRole: true,
    steps: ({ text }) => replyWith(planReply(extractGoal(text))),
  },
];
