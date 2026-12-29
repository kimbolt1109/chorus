import {
  endOfText,
  evenShare,
  filesOfTask,
  openQuestionsOf,
  outputLabel,
  renderGoal,
  renderMergedTasks,
  safeUserText,
  startOfText,
  type CheckOutput,
  type MergeBlame,
  type ModelRef,
  type PlannedTask,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { DiffStat } from "@/domain/git/workspaceGit.js";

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
    "3. Do not run git commit, git merge --abort, or switch branches. Uriel commits once conflicts are resolved.",
    "4. Summarize how you resolved the conflicts in your final reply.",
  ].join("\n");
}

/** What an integration fixer did, for the one after it. */
export interface FixerAttempt {
  attempt: number;
  /** Whether its change was committed; if not, nothing of it is left. */
  isKept: boolean;
  /** It was not kept because it changed agent settings. */
  hasChangedSettings?: boolean;
  /** Its final words. */
  reply: string;
}

/** All the summaries in a fixer's prompt together, and all the tasks named on one line each. */
const FIXER_SUMMARY_CHARS = 4_000;
const FIXER_TASK_LIST_CHARS = 3_000;
const LAST_WORDS_CHARS = 1_500;

function withSummaries(entries: readonly { line: string; summary: string }[]): string {
  const share = evenShare(
    entries.map(({ summary }) => summary.length),
    FIXER_SUMMARY_CHARS,
  );
  const text = entries.map(({ line, summary }) =>
    summary === "" ? line : `${line}\n  Its worker's summary: ${startOfText(summary, share)}`,
  );
  return safeUserText(text.join("\n"));
}

/** The merges to look at first, with what their workers said, then every other task on one line. */
function renderMerged(tasks: readonly TeamTask[], brokenBy: readonly MergeBlame[]): string {
  const merged = tasks.filter((task) => task.status === "merged");
  const summaryOf = (id: string) =>
    merged.find(({ planned }) => planned.id === id)?.result?.summary.trim() ?? "";
  if (brokenBy.length === 0) {
    if (merged.length === 0) return "Merged tasks:\n- (none)";
    const entries = merged.map(({ planned }) => ({
      line: `- ${planned.id} (${planned.title})`,
      summary: summaryOf(planned.id),
    }));
    return `Merged tasks (no single merge is known to have broken the check):\n${withSummaries(entries)}`;
  }
  const culprits = brokenBy.map(({ taskId, from, commit, news }) => {
    const title = tasks.find(({ planned }) => planned.id === taskId)?.planned.title;
    const name = title === undefined ? taskId : `${taskId} (${title})`;
    const command = `git diff ${from.slice(0, 12)} ${commit.slice(0, 12)}`;
    return {
      line: `- ${name}: ${news}. \`${command}\` shows what the merge brought in.`,
      summary: summaryOf(taskId),
    };
  });
  const others = merged
    .filter(({ planned }) => !brokenBy.some(({ taskId }) => taskId === planned.id))
    .map((task) => ({ ...task.planned, files: filesOfTask(task) }));
  const rest =
    others.length === 0
      ? ""
      : `\n\nOther merged tasks:\n${safeUserText(renderMergedTasks(others, FIXER_TASK_LIST_CHARS))}`;
  return `The check broke when these were merged, oldest first. Start there, but the fault itself can lie in earlier work that only shows since:\n${withSummaries(culprits)}${rest}`;
}

function renderPrevious({ attempt, isKept, hasChangedSettings, reply }: FixerAttempt): string {
  const lost =
    hasChangedSettings === true
      ? "It changed agent settings, such as files in .claude, which no agent of a run may do, so its change was taken out again."
      : "It did not leave its change on this branch, so the change was taken out again.";
  const change = isKept
    ? "Its change is committed on this branch, and the check still fails."
    : lost;
  const words = endOfText(reply, LAST_WORDS_CHARS);
  const said =
    words === "" ? "It said nothing." : `Its last words, not checked:\n${safeUserText(words)}`;
  return `Another agent made attempt ${attempt} before you. ${change} ${said}`;
}

export function buildFixerPrompt(input: {
  goal: string;
  tasks: readonly TeamTask[];
  brokenBy?: readonly MergeBlame[];
  previous?: FixerAttempt | null;
  checkOutput: CheckOutput;
  exitCode: number | null;
  attempt: number;
  maxAttempts: number;
}): string {
  const previous = input.previous ?? null;
  const tail =
    input.checkOutput.tail.trim() === "" ? "(no output)" : input.checkOutput.tail.trimEnd();
  const fence = codeFenceFor(tail);
  return [
    `You are fixing an integration check failure (attempt ${input.attempt} of ${input.maxAttempts}).`,
    "",
    `Goal:\n${input.goal}`,
    "",
    renderMerged(input.tasks, input.brokenBy ?? []),
    "",
    ...(previous === null ? [] : [renderPrevious(previous), ""]),
    `Failing command: \`${input.checkOutput.command}\` (exit code: ${input.exitCode ?? "unknown"})`,
    `${outputLabel(input.checkOutput)}:`,
    `${fence}text`,
    tail,
    fence,
    "",
    "Instructions:",
    "1. Diagnose the root cause in the current integration worktree and fix it cleanly.",
    "2. Re-run the check command if helpful, and make sure tests/lint/build pass without weakening checks.",
    "3. Do not commit, push, or switch branches. Leave your changes in the working tree for Uriel to commit.",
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
  const isAsked = tasks.some((task) => openQuestionsOf(task).length > 0);
  const risks = isAsked ? "The questions below are still open." : "None recorded.";
  return `## What changed\nGoal: ${goal}\n${changed}\n\n## What was verified\n${verified}\n\n## Open risks\n${risks}`;
}

function codeFenceFor(content: string): string {
  let maxRun = 2;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(maxRun + 1);
}
