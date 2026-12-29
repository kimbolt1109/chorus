import type { TeamBlockTag } from "./resultBlocks.js";
import type { JudgeBlock, TaskResult, TeamPlan, VerdictBlock } from "./teamPlan.js";

const BLOCK_FENCE = "```";
const HAS_FENCE_LINE = /^[ \t]*(?:`{3,}|~{3,})/m;

/** Wraps `content` in a code fence long enough that backticks inside it cannot close the fence. */
export function fenced(content: string, info = ""): string {
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}${info}\n${content}\n${fence}`;
}

/**
 * Defensively fences caller-supplied text when it contains a fence line, so an unbalanced code
 * fence inside user or agent text can never swallow the closing format block.
 */
export function safeUserText(content: string): string {
  return HAS_FENCE_LINE.test(content) ? fenced(content, "text") : content;
}

/** The exact fence an agent must reply with: opening tag, JSON example, closing fence. */
export function renderBlockFormat(tag: TeamBlockTag, example: unknown): string {
  return `${BLOCK_FENCE}${tag}\n${JSON.stringify(example, null, 2)}\n${BLOCK_FENCE}`;
}

const FORMAT_LEAD = `Finish your reply with exactly one ${BLOCK_FENCE}`;

/** Sentence that introduces a format example, shared so every prompt says it the same way. */
export function introduceBlockFormat(tag: TeamBlockTag): string {
  return `${FORMAT_LEAD}${tag} block in this format. The values are an example of the shape only; write your own.`;
}

/** `prompt` with `section` ahead of its closing reply format, or at its end when it asks for none. */
export function insertBeforeBlockFormat(prompt: string, section: string): string {
  const at = prompt.lastIndexOf(`\n\n${FORMAT_LEAD}`);
  return at === -1
    ? `${prompt}\n\n${section}`
    : `${prompt.slice(0, at)}\n\n${section}${prompt.slice(at)}`;
}

export const PLAN_EXAMPLE: TeamPlan = {
  summary:
    "Add a retrying HTTP client, then make the sync command resume safely after an interruption.",
  tasks: [
    {
      id: "http-client",
      title: "Add a retrying HTTP client",
      brief:
        "Create src/lib/httpClient.ts exporting fetchWithRetry(url, options). Retry network errors and 5xx responses up to 3 times with exponential backoff starting at 200 ms. Never retry 4xx responses. Add unit tests with a fake fetch.",
      dependsOn: [],
      area: ["src/lib/httpClient.ts", "src/lib/httpClient.test.ts"],
      kind: "implement",
      difficulty: "medium",
      topology: "solo",
      acceptance: [
        "fetchWithRetry retries a 503 response and returns the later 200 response",
        "fetchWithRetry does not retry a 404 response",
        "Backoff delays double between attempts and the tests do not sleep for real",
      ],
    },
    {
      id: "resumable-sync",
      title: "Make the sync command resumable",
      brief:
        "In src/commands/sync.ts, write a checkpoint after every batch so an interrupted sync continues from the last completed batch. Use fetchWithRetry from src/lib/httpClient.ts for every request. Two sync processes must never write the same checkpoint at once.",
      dependsOn: ["http-client"],
      area: ["src/commands/sync.ts", "src/commands/sync.test.ts"],
      kind: "implement",
      difficulty: "hardest",
      topology: "best_of_n",
      n: 2,
      acceptance: [
        "Killing the process mid-sync and running it again skips batches that already completed",
        "A second concurrent sync exits with a clear error instead of corrupting the checkpoint",
        "Every network call in sync.ts goes through fetchWithRetry",
      ],
    },
  ],
  risks: ["The checkpoint format is new, so older state files need a clear error message."],
};

export const RESULT_EXAMPLE: TaskResult = {
  summary:
    "Added fetchWithRetry with exponential backoff. 5xx responses and network errors are retried up to 3 times; 4xx responses are returned immediately.",
  filesChanged: ["src/lib/httpClient.ts", "src/lib/httpClient.test.ts"],
  checks: [{ command: "pnpm test", passed: true, note: "42 tests passed" }],
  openQuestions: [],
};

export const VERDICT_EXAMPLE: VerdictBlock = {
  decision: "fail",
  score: 64,
  summary:
    "1. Retries a 503: met (httpClient.test.ts covers it). 2. No retry on 404: met. 3. Tests do not sleep: not met, one test waits on a real timer.",
  issues: [
    {
      severity: "major",
      file: "src/lib/httpClient.test.ts",
      line: 41,
      description:
        "The backoff test uses a real 200 ms timer, so it is slow and can flake. Use fake timers.",
    },
    {
      severity: "nit",
      description: "The options type could be exported for callers.",
    },
  ],
};

export function judgeExample(winner: string): JudgeBlock {
  return {
    winner,
    reasons:
      "Meets every acceptance item with the smallest change, and its tests cover the failure paths.",
    synthesis: "Also adopt the other candidate's clearer error message for an exhausted retry.",
  };
}
