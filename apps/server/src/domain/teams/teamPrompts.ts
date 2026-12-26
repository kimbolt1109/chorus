import {
  renderGoal,
  type ModelRef,
  type PlannedTask,
  type SummaryPromptInput,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { DiffStat } from "@/domain/git/workspaceGit.js";

export type CheckOutput = NonNullable<SummaryPromptInput["checkOutput"]>;

export function buildResolverPrompt(input: {
  goal: string;
  task: PlannedTask;
  taskBranch: string;
  integrationBranch: string;
  conflicts: readonly string[];
}): string {
  const files = input.conflicts.map((file) => `- ${file}`).join("\n");
  return [
    "You are resolving a git merge conflict on a team of AI coding agents.",
    "",
    renderGoal(input.goal, "resolver"),
    "",
    `Task ${input.task.id}: ${input.task.title}`,
    `Merging branch \`${input.taskBranch}\` into integration branch \`${input.integrationBranch}\`.`,
    "",
    "Task brief:",
    input.task.brief,
    "",
    "Conflicted files:",
    files,
    "",
    "Instructions:",
    "1. Inspect every conflicted file in the current working directory and resolve all conflict markers cleanly.",
    "2. Preserve both the already-merged work on the integration branch and the intended behaviour of this task.",
    "3. Do not run git commit, git merge --abort, or switch branches. Chorus commits once conflicts are resolved.",
    "4. Summarize how you resolved the conflicts in your final reply.",
  ].join("\n");
}

export function buildFixerPrompt(input: {
  goal: string;
  tasks: readonly TeamTask[];
  checkOutput: CheckOutput;
  exitCode: number | null;
  attempt: number;
  maxAttempts: number;
}): string {
  const merged = input.tasks
    .filter((task) => task.status === "merged")
    .map(
      (task) => `- ${task.planned.id} (${task.planned.title}): ${task.result?.summary ?? "merged"}`,
    )
    .join("\n");
  const tail =
    input.checkOutput.tail.trim() === "" ? "(no output)" : input.checkOutput.tail.trimEnd();
  const fence = codeFenceFor(tail);
  return [
    `You are fixing an integration check failure (attempt ${input.attempt} of ${input.maxAttempts}).`,
    "",
    `Goal:\n${input.goal}`,
    "",
    `Merged tasks:\n${merged === "" ? "- (none)" : merged}`,
    "",
    `Failing command: \`${input.checkOutput.command}\` (exit code: ${input.exitCode ?? "unknown"})`,
    "Last output:",
    `${fence}text`,
    tail,
    fence,
    "",
    "Instructions:",
    "1. Diagnose the root cause in the current integration worktree and fix it cleanly.",
    "2. Re-run the check command if helpful, and make sure tests/lint/build pass without weakening checks.",
    "3. Do not commit, push, or switch branches. Leave your changes in the working tree for Chorus to commit.",
  ].join("\n");
}

export function buildAskAgentPrompt(
  fromLabel: string,
  question: string,
  sideTurnContext?: { targetLabel: string; taskSummary?: string; goal?: string },
): string {
  const lines: string[] = [];
  if (sideTurnContext !== undefined) {
    lines.push(
      `You are answering a read-only side question on behalf of busy teammate ${sideTurnContext.targetLabel}.`,
    );
    if (sideTurnContext.goal !== undefined) {
      lines.push("", renderGoal(sideTurnContext.goal, "helper"), "");
    }
    if (sideTurnContext.taskSummary !== undefined && sideTurnContext.taskSummary.trim() !== "") {
      lines.push(`Their current task context: ${sideTurnContext.taskSummary}`);
    }
    lines.push("");
  }
  lines.push(
    `Direct question from teammate ${fromLabel}:`,
    "",
    question,
    "",
    "Reply concisely with the direct answer only. Do not call ask_agent back and do not modify files.",
  );
  return lines.join("\n");
}

export function formatDiffStat(stat: DiffStat): string {
  if (stat.files === 0 && stat.additions === 0 && stat.deletions === 0) return "no changes";
  const filesLabel = stat.files === 1 ? "1 file changed" : `${stat.files} files changed`;
  return `${filesLabel}, ${stat.additions} insertions(+), ${stat.deletions} deletions(-)`;
}

export function buildRosterSummary(run: TeamRun): Array<{ label: string; ref: ModelRef }> {
  const { routing } = run.options;
  const groups: Array<[string, ModelRef[]]> = [
    ["easy", routing.easy],
    ["medium", routing.medium],
    ["hard", routing.hard],
    ["hardest", routing.hardest],
    ["reviewers", routing.reviewers],
    ["judges", routing.judges],
  ];
  const entries: Array<{ label: string; ref: ModelRef }> = [];
  for (const [label, refs] of groups) {
    const first = refs[0];
    if (first !== undefined) entries.push({ label, ref: first });
  }
  return entries;
}

export function fallbackSummary(
  goal: string,
  tasks: readonly TeamTask[],
  checkOutput: CheckOutput | null,
): string {
  const changed = tasks
    .map(
      (t) =>
        `- ${t.planned.title} [${t.status}]: ${t.result?.summary ?? t.escalation ?? "no summary"}`,
    )
    .join("\n");
  const verified =
    checkOutput === null
      ? "No integration check command was configured."
      : `\`${checkOutput.command}\`: ${checkOutput.passed ? "passed" : "failed"}.`;
  return `## What changed\nGoal: ${goal}\n${changed}\n\n## What was verified\n${verified}\n\n## Open risks\nNone recorded.`;
}

function codeFenceFor(content: string): string {
  let maxRun = 2;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(maxRun + 1);
}
