import {
  buildConductorPrompt,
  buildRepairPrompt,
  buildSummaryPrompt,
  clampPermissionMode,
  extractFencedBlock,
  openQuestionsSection,
  parseTeamBlock,
  teamPlanProblems,
  TeamPlanSchema,
  validateTeamPlan,
  type CheckOutput,
  type Failure,
  type McpServerSpec,
  type Project,
  type TeamBlockTag,
  type TeamPlan,
  type TeamRun,
  type TeamTask,
  type Thread,
  type ThreadStatus,
} from "@chorus/core";
import type { z } from "zod";

import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort, TurnSeat } from "@/domain/threads/threadPorts.js";

import { settingsChangedReason } from "./agentSettings.js";
import { FolderRefusedError } from "./folderGuard.js";
import type { FolderSettings } from "./folderSettings.js";
import type { AskAgentRequest } from "./teamBridge.js";
import type { TeamPersistence } from "./teamPersistence.js";
import { buildAskAgentPrompt, buildRosterSummary, fallbackSummary } from "./teamPrompts.js";
import type { TeamSessionPool } from "./teamSessionPool.js";

const BUSY_THREAD_STATUSES: ReadonlySet<ThreadStatus> = new Set(["starting", "running", "waiting"]);

export interface StructuredTurnOptions<T> {
  threads: ThreadServicePort;
  threadId: string;
  prompt: string;
  tag: TeamBlockTag;
  schema: z.ZodType<T>;
  mcpServers?: McpServerSpec[];
  signal?: AbortSignal;
  /** The agent's place, which it gives up while its provider does not answer for long. */
  seat?: TurnSeat;
  /** Somebody waits for the answer, so a provider that does not answer is not waited for. */
  isAwaited?: boolean;
  /** Optional hook to accept a value submitted directly via MCP (e.g. `submit_result`). */
  acceptBridgeResult?: () => T | null;
  /** Optional hook to clear a previously submitted MCP value before running a repair turn. */
  clearBridgeResult?: () => void;
  /** Optional extra semantic validation beyond Zod (e.g. DAG check, valid judge label). */
  validate?: (
    value: T,
  ) => { ok: true } | { ok: false; reason: string; problems?: readonly string[] };
}

export type StructuredTurnResult<T> =
  | { ok: true; value: T; finalText: string }
  /**
   * `unusableReply`: the turns finished, but no usable block came out of them. `failure`: what ended
   * the last one, when it did not finish.
   */
  | { ok: false; reason: string; unusableReply?: true; failure?: Failure };

/** Whether the agent was cut off because its account has no quota. */
export function isOutOfQuota<T>(
  result: StructuredTurnResult<T>,
): result is Extract<StructuredTurnResult<T>, { ok: false }> {
  return !result.ok && result.failure?.class === "usage_limit";
}

const MAX_REPAIR_TURNS = 2;

/**
 * Runs one structured turn, with a repair turn when the agent's reply misses or breaks the expected
 * fenced block (or fails extra validation). A repair that got further, by leaving fewer problems or
 * only other ones, is followed by one more.
 */
export async function runStructuredTurn<T>(
  options: StructuredTurnOptions<T>,
): Promise<StructuredTurnResult<T>> {
  const { signal } = options;
  let text = options.prompt;
  let submitted: T | null = null;
  let before: readonly string[] | null = null;
  for (let repairs = 0; ; repairs += 1) {
    if (isAbortedSignal(signal)) return { ok: false, reason: "aborted" };
    const outcome = await options.threads.runTeamTurn(
      options.threadId,
      { text, attachments: [] },
      {
        mcpServers: options.mcpServers,
        signal,
        seat: options.seat,
        isAwaited: options.isAwaited,
        ...(repairs > 0 ? { withoutOwnerMessages: true, isFollowUp: true } : {}),
      },
    );
    if (isAbortedSignal(signal)) return { ok: false, reason: "aborted" };
    const { finalText } = outcome;
    if (outcome.status !== "completed") {
      if (submitted !== null) return { ok: true, value: submitted, finalText };
      const turn = repairs > 0 ? "repair turn" : "turn";
      const { failure } = outcome;
      const reason = failure?.message ?? `${turn} ${outcome.status}`;
      return { ok: false, reason, ...(failure === null ? {} : { failure }) };
    }

    const reply = readReply(finalText, options);
    if (reply.ok) return { ok: true, value: reply.value, finalText };
    submitted = reply.submitted ?? submitted;
    const problems = reply.problems ?? [reply.reason];
    const mayTryAgain = before === null || isProgress(before, problems);
    if (repairs === MAX_REPAIR_TURNS || !mayTryAgain) {
      if (submitted !== null) return { ok: true, value: submitted, finalText };
      return { ok: false, reason: reply.reason, unusableReply: true };
    }
    before = problems;
    // What was submitted before must not stand in for the answer to the repair turn.
    options.clearBridgeResult?.();
    text = buildRepairPrompt(options.tag, reply.reason);
  }
}

function isProgress(before: readonly string[], after: readonly string[]): boolean {
  return after.length < before.length || !after.some((problem) => before.includes(problem));
}

/** Runs the conductor planning turn (with its repair turns) and returns the parsed plan. */
export function runConductorPlanningTurn(input: {
  run: TeamRun;
  project: Project;
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  pool: TeamSessionPool;
  signal: AbortSignal;
  /** Playbook lessons for the planner. */
  lessons?: readonly string[];
}): Promise<StructuredTurnResult<TeamPlan>> {
  const conductorId = ensureConductorThread(
    input.run,
    input.project,
    input.store,
    input.persistence,
    input.pool,
  );
  const mcp = input.pool.mcpForThread({
    runId: input.run.id,
    taskId: null,
    threadId: conductorId,
    role: "conductor",
    label: "Conductor",
  });
  return runStructuredTurn({
    threads: input.threads,
    threadId: conductorId,
    prompt: buildConductorPrompt({
      goal: input.run.goal,
      projectName: input.project.name,
      checkCommand: input.run.options.checkCommand ?? input.project.checkCommand,
      feedback: input.run.feedback,
      previousPlan: input.run.plan,
      roster: buildRosterSummary(input.run),
      lessons: input.lessons,
    }),
    tag: "chorus-plan",
    schema: TeamPlanSchema,
    mcpServers: mcp.mcpServers,
    signal: input.signal,
    validate: (plan) => {
      const check = validateTeamPlan(plan);
      if (check.ok) return check;
      const ids = [...new Set(plan.tasks.map(({ id }) => id))].join(", ");
      return {
        ok: false,
        reason: `${check.reason}. Task ids in the plan: ${ids}`,
        problems: teamPlanProblems(plan),
      };
    },
  });
}

function ensureConductorThread(
  run: TeamRun,
  project: Project,
  store: Store,
  persistence: TeamPersistence,
  pool: TeamSessionPool,
): string {
  if (run.conductorThreadId !== null && store.getThread(run.conductorThreadId) !== null) {
    return run.conductorThreadId;
  }
  const { thread } = pool.openAgentThread({
    runId: run.id,
    projectId: project.id,
    taskId: null,
    role: "conductor",
    title: `Conductor: ${run.goal.slice(0, 48)}`,
    modelRef: run.options.conductor,
    mode: pool.conductorMode(run.options.conductor.profileId, project.defaultMode),
    worktree: null,
  });
  persistence.updateRun(run.id, (current) => ({ ...current, conductorThreadId: thread.id }));
  return thread.id;
}

/** Generates the conductor's final summary, falling back to a deterministic summary on error. */
export async function generateConductorSummary(input: {
  run: TeamRun;
  project: Project;
  tasks: readonly TeamTask[];
  checkOutput: CheckOutput | null;
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  pool: TeamSessionPool;
  signal: AbortSignal;
}): Promise<string> {
  const conductorId = ensureConductorThread(
    input.run,
    input.project,
    input.store,
    input.persistence,
    input.pool,
  );
  const mcp = input.pool.mcpForThread({
    runId: input.run.id,
    taskId: null,
    threadId: conductorId,
    role: "conductor",
    label: "Conductor",
  });
  const openQuestions = openQuestionsSection(input.tasks);
  const outcome = await input.threads.runTeamTurn(
    conductorId,
    {
      text: buildSummaryPrompt({
        goal: input.run.goal,
        tasks: input.tasks.map((t) => ({
          title: t.planned.title,
          status: t.status,
          summary: t.result?.summary ?? t.escalation,
        })),
        checkOutput: input.checkOutput,
        openQuestions,
      }),
      attachments: [],
    },
    // A plain summary is at hand, and the owner waits for the result.
    { mcpServers: mcp.mcpServers, signal: input.signal, isAwaited: true },
  );
  const summary =
    outcome.status === "completed" && outcome.finalText.trim() !== ""
      ? outcome.finalText.trim()
      : fallbackSummary(input.run.goal, input.tasks, input.checkOutput);
  // In the agents' own words, since a model may leave out or soften what the owner has to decide.
  return openQuestions === "" ? summary : `${summary}\n\n${openQuestions}`;
}

/**
 * Runs an `ask_agent` side turn. Preserves the target's existing MCP config when idle so its
 * provider session is reused, or spawns a read-only helper thread when the target is busy.
 */
export async function executeAskAgentTurn(input: {
  runId: string;
  request: AskAgentRequest;
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  pool: TeamSessionPool;
  folderSettings: Pick<FolderSettings, "changed">;
  signal: AbortSignal;
}): Promise<string> {
  const target = input.store.getThread(input.request.targetThreadId);
  if (target === null || target.team?.runId !== input.runId) {
    throw new Error(`Thread "${input.request.targetThreadId}" does not belong to this run`);
  }

  // A question must not borrow more permission than its asker has.
  const asker = input.store.getThread(input.request.fromThreadId);
  const outranked = asker === null || clampPermissionMode(target.mode, asker.mode) !== target.mode;
  if (outranked || BUSY_THREAD_STATUSES.has(target.status)) {
    return runReadOnlySideTurn(target, asker, input);
  }

  const targetMcp = input.pool.mcpForThread({
    runId: input.runId,
    taskId: target.team.taskId,
    threadId: target.id,
    role: target.team.role,
    label: target.title,
  });
  const question = buildAskAgentPrompt(input.request.fromLabel, input.request.question);
  const outcome = await input.threads
    .runTeamTurn(
      target.id,
      { text: question, attachments: [] },
      {
        mcpServers: targetMcp.mcpServers,
        signal: input.signal,
        isAwaited: true,
        withoutOwnerMessages: true,
      },
    )
    .catch((error: unknown) => {
      throw error instanceof FolderRefusedError ? cannotBeAsked(error.files) : error;
    });
  if (outcome.status !== "completed") {
    throw new Error(outcome.failure?.message ?? `target agent turn ${outcome.status}`);
  }
  return outcome.finalText.trim();
}

/** For the agent that asked; what the owner can do about such a folder is not for it to do. */
function cannotBeAsked(edited: readonly string[]): Error {
  return new Error(`${settingsChangedReason(edited)}, so it cannot be asked`);
}

/** Who answers a side question: the target's CLI, or the asker's when the target's cannot be held read-only. */
function sideTurnSeat(pool: TeamSessionPool, target: Thread, asker: Thread | null) {
  const ceiling = asker?.mode ?? "plan";
  for (const thread of [target, asker]) {
    if (thread === null) continue;
    const mode = pool.readOnlyModeFor(thread.profileId, ceiling);
    if (mode !== null) return { profileId: thread.profileId, model: thread.model, mode };
  }
  throw new Error(
    `"${target.title}" cannot be asked right now: neither its agent nor the asker's can answer read-only`,
  );
}

/** A throwaway read-only agent reads the target's folder and answers, leaving its thread alone. */
async function runReadOnlySideTurn(
  target: Thread,
  asker: Thread | null,
  input: {
    runId: string;
    request: AskAgentRequest;
    persistence: TeamPersistence;
    threads: ThreadServicePort;
    pool: TeamSessionPool;
    folderSettings: Pick<FolderSettings, "changed">;
    signal: AbortSignal;
  },
): Promise<string> {
  const taskSummary =
    target.team?.taskId !== null && target.team?.taskId !== undefined
      ? input.persistence.listTasks(input.runId).find((t) => t.id === target.team?.taskId)?.planned
          .brief
      : undefined;
  if (target.projectId === null) {
    throw new Error(`Thread "${target.id}" has no project to run a side turn in`);
  }
  const seat = sideTurnSeat(input.pool, target, asker);
  if (target.worktree !== null) {
    const readsEnvFile = input.pool.readsProjectEnvFile(seat.profileId);
    const { folderSettings, runId } = input;
    const edited = await folderSettings.changed(runId, target.worktree, readsEnvFile);
    if (edited.length > 0) throw cannotBeAsked(edited);
  }
  const helper = input.threads.createTeamThread({
    projectId: target.projectId,
    ...seat,
    title: `Side-turn: ${target.title}`,
    worktree: target.worktree,
    team: {
      runId: input.runId,
      taskId: target.team?.taskId ?? null,
      role: target.team?.role ?? "worker",
    },
    parentThreadId: target.id,
  });
  try {
    const outcome = await input.threads.runTeamTurn(
      helper.id,
      {
        text: buildAskAgentPrompt(input.request.fromLabel, input.request.question, {
          targetLabel: target.title,
          taskSummary,
          goal: input.persistence.getRun(input.runId)?.goal,
        }),
        attachments: [],
      },
      // It starts in a folder another agent writes to, so no hooks run.
      {
        signal: input.signal,
        isAwaited: true,
        disableHooks: true,
        withoutOwnerMessages: true,
      },
    );
    if (outcome.status !== "completed") {
      throw new Error(outcome.failure?.message ?? `side-turn agent ${outcome.status}`);
    }
    return outcome.finalText.trim();
  } finally {
    await input.threads.closeThreadSession(helper.id).catch(() => undefined);
  }
}

function isAbortedSignal(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

/** `submitted`: a usable value sent with the tool ahead of a block that cannot be used. */
type ReplyReading<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; problems?: readonly string[]; submitted?: T };

/** The final block is the agent's last word; what it submitted before counts when there is none. */
function readReply<T>(
  finalText: string,
  options: Pick<StructuredTurnOptions<T>, "tag" | "schema" | "acceptBridgeResult" | "validate">,
): ReplyReading<T> {
  const validated = (value: T): ReplyReading<T> => {
    const check = options.validate?.(value) ?? { ok: true as const };
    return check.ok ? { ok: true, value } : check;
  };
  const submission = options.acceptBridgeResult?.() ?? null;
  const submitted = submission === null ? null : validated(submission);
  if (submitted !== null && extractFencedBlock(finalText, options.tag) === null) return submitted;

  const parsed = parseTeamBlock(finalText, options.tag, options.schema);
  const reply = parsed.ok ? validated(parsed.value) : parsed;
  if (reply.ok || submitted?.ok !== true) return reply;
  return { ...reply, submitted: submitted.value };
}
