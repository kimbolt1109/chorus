import {
  buildRepairPrompt,
  parseTeamBlock,
  type JudgeBlock,
  type McpServerSpec,
  type ModelRef,
  type PlannedTask,
  type SummaryPromptInput,
  type TeamBlockTag,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

export type CheckOutput = NonNullable<SummaryPromptInput["checkOutput"]>;
import type { z } from "zod";

import type { DiffStat } from "@/domain/git/workspaceGit.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

export interface StructuredTurnOptions<T> {
  threads: ThreadServicePort;
  threadId: string;
  prompt: string;
  tag: TeamBlockTag;
  schema: z.ZodType<T>;
  mcpServers?: McpServerSpec[];
  signal?: AbortSignal;
  /** Optional hook to accept a value submitted directly via MCP (e.g. `submit_result`). */
  acceptBridgeResult?: () => T | null;
  /** Optional extra semantic validation beyond Zod (e.g. DAG check, valid judge label). */
  validate?: (value: T) => { ok: true } | { ok: false; reason: string };
}

export type StructuredTurnResult<T> =
  { ok: true; value: T; finalText: string } | { ok: false; reason: string; interrupted: boolean };

/**
 * Runs one structured turn and performs at most one repair turn when the agent's reply misses or
 * breaks the expected fenced block (or fails extra validation).
 */
export async function runStructuredTurn<T>(
  options: StructuredTurnOptions<T>,
): Promise<StructuredTurnResult<T>> {
  const turnOptions = { mcpServers: options.mcpServers, signal: options.signal };
  const first = await options.threads.runTeamTurn(
    options.threadId,
    { text: options.prompt, attachments: [] },
    turnOptions,
  );
  if (first.status !== "completed") {
    return {
      ok: false,
      reason: first.failure?.message ?? `turn ${first.status}`,
      interrupted: first.status === "interrupted" || options.signal?.aborted === true,
    };
  }

  const parsedFirst = extractAndValidate(first.finalText, options);
  if (parsedFirst.ok) return { ok: true, value: parsedFirst.value, finalText: first.finalText };
  if (isAbortedSignal(options.signal)) {
    return { ok: false, reason: "aborted", interrupted: true };
  }

  const repair = await options.threads.runTeamTurn(
    options.threadId,
    { text: buildRepairPrompt(options.tag, parsedFirst.reason), attachments: [] },
    turnOptions,
  );
  if (repair.status !== "completed") {
    return {
      ok: false,
      reason: repair.failure?.message ?? `repair turn ${repair.status}`,
      interrupted: repair.status === "interrupted" || isAbortedSignal(options.signal),
    };
  }

  const parsedRepair = extractAndValidate(repair.finalText, options);
  if (parsedRepair.ok) {
    return { ok: true, value: parsedRepair.value, finalText: repair.finalText };
  }
  return { ok: false, reason: parsedRepair.reason, interrupted: false };
}

function isAbortedSignal(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function extractAndValidate<T>(
  finalText: string,
  options: Pick<StructuredTurnOptions<T>, "tag" | "schema" | "acceptBridgeResult" | "validate">,
): { ok: true; value: T } | { ok: false; reason: string } {
  const bridged = options.acceptBridgeResult?.() ?? null;
  if (bridged !== null) {
    const check = options.validate?.(bridged) ?? { ok: true as const };
    return check.ok ? { ok: true, value: bridged } : check;
  }
  const parsed = parseTeamBlock(finalText, options.tag, options.schema);
  if (!parsed.ok) return parsed;
  const check = options.validate?.(parsed.value) ?? { ok: true as const };
  return check.ok ? { ok: true, value: parsed.value } : check;
}

export function buildResolverPrompt(input: {
  task: PlannedTask;
  taskBranch: string;
  integrationBranch: string;
  conflicts: readonly string[];
}): string {
  const files = input.conflicts.map((file) => `- ${file}`).join("\n");
  return [
    "You are resolving a git merge conflict on a team of AI coding agents.",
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
  return [
    `You are fixing an integration check failure (attempt ${input.attempt} of ${input.maxAttempts}).`,
    "",
    `Goal:\n${input.goal}`,
    "",
    `Merged tasks:\n${merged === "" ? "- (none)" : merged}`,
    "",
    `Failing command: \`${input.checkOutput.command}\` (exit code: ${input.exitCode ?? "unknown"})`,
    "Last output:",
    "```text",
    tail,
    "```",
    "",
    "Instructions:",
    "1. Diagnose the root cause in the current integration worktree and fix it cleanly.",
    "2. Re-run the check command if helpful, and make sure tests/lint/build pass without weakening checks.",
    "3. Do not commit, push, or switch branches. Leave your changes in the working tree for Chorus to commit.",
  ].join("\n");
}

export function buildAskAgentPrompt(fromLabel: string, question: string): string {
  return [
    `Direct question from teammate ${fromLabel}:`,
    "",
    question,
    "",
    "Reply concisely with the direct answer only. Do not call ask_agent back and do not modify files.",
  ].join("\n");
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

export function validateJudgeBlock(
  block: JudgeBlock,
  validLabels: ReadonlySet<string>,
  mode: "best_of_n" | "debate",
): { ok: true } | { ok: false; reason: string } {
  if (!validLabels.has(block.winner)) {
    return {
      ok: false,
      reason: `winner "${block.winner}" is not one of the valid labels: ${[...validLabels].join(", ")}`,
    };
  }
  if (mode === "debate" && block.synthesis.trim() === "") {
    return { ok: false, reason: 'debate judge must provide a non-empty "synthesis"' };
  }
  return { ok: true };
}
