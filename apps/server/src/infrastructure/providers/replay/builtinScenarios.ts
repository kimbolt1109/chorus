import type { ReplayStep, ScenarioEntry } from "./scenarios.js";
import { TEAM_SCENARIOS } from "./teamScenarios.js";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

function echoReply(text: string): string {
  const quoted = text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `Replay echo. You wrote:\n\n${quoted}`;
}

/** Fallback for any text no other scenario matches. */
export const ECHO_SCENARIO: ScenarioEntry = {
  id: "echo",
  title: "Echo",
  match: ".*",
  steps: ({ text }) => [{ type: "text", text: echoReply(text) }],
};

const SHOW_EVERYTHING_STEPS: ReplayStep[] = [
  {
    type: "reasoning",
    text: "The user asked for every step type, so I will walk through them in order.",
  },
  {
    type: "text",
    text: "Here is one of every step type:\n\n- reasoning\n- tool call\n- todo list\n- commands\n- file change\n- subagent\n- question",
  },
  { type: "tool_call", kind: "search", title: "Search the workspace for TODO markers" },
  {
    type: "todo",
    items: [
      { text: "Read the brief", status: "completed" },
      { text: "Make the change", status: "in_progress" },
      { text: "Run the checks", status: "pending" },
    ],
  },
  {
    type: "command",
    command: "pnpm run test",
    output: "Running 3 tests\nall passed\n",
    exitCode: 0,
  },
  { type: "command", command: "pnpm run lint", output: "error: one problem\n", exitCode: 1 },
  {
    type: "file_change",
    path: "replay-demo.md",
    content: "# Replay demo\n\nWritten by the replay provider.\n",
    needsApproval: true,
  },
  {
    type: "subagent",
    name: "reviewer",
    description: "Reads the change for obvious problems",
    text: "Nothing blocking found.",
  },
  {
    type: "question",
    title: "Where should the demo go?",
    questions: [
      {
        id: "where",
        prompt: "Pick a target",
        choices: ["docs", "src"],
        multiSelect: false,
        allowFreeText: true,
      },
    ],
  },
  { type: "delay", ms: 200 },
  { type: "text", text: "Done. Every step type has run." },
];

const SHOW_EVERYTHING: ScenarioEntry = {
  id: "show-everything",
  title: "Show me everything",
  match: "show me everything",
  steps: SHOW_EVERYTHING_STEPS,
};

const USAGE_LIMIT: ScenarioEntry = {
  id: "usage-limit",
  title: "Usage limit",
  match: "^\\s*usage limit\\s*$",
  steps: ({ now }) => [
    { type: "text", text: "Checking the plan quota before I start." },
    {
      type: "usage_limit",
      resetsAt: new Date(Date.parse(now) + FIVE_HOURS_MS).toISOString(),
    },
  ],
};

const FAIL: ScenarioEntry = {
  id: "fail",
  title: "Scripted failure",
  match: "^\\s*fail\\s*$",
  steps: [
    { type: "text", text: "Starting a run that will fail." },
    { type: "command", command: "pnpm run test", output: "boom\n", exitCode: 2 },
    {
      type: "fail",
      failure: {
        class: "provider_error",
        message: "Replay scripted failure: the run was told to fail.",
        code: "replay_scripted_failure",
        retryable: false,
      },
    },
  ],
};

/** Matched in this order; the echo fallback is last so it only catches what nothing else takes. */
export const BUILTIN_SCENARIOS: readonly ScenarioEntry[] = [
  ...TEAM_SCENARIOS,
  SHOW_EVERYTHING,
  USAGE_LIMIT,
  FAIL,
  ECHO_SCENARIO,
];
