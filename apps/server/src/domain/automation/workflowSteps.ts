import type {
  Failure,
  HumanQuestion,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStep,
  WorkflowStepState,
} from "@chorus/core";

import type { CheckCommandRunner, CheckRunResult } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { commandStepProblem, placeholderNote } from "./commandStepPolicy.js";
import {
  containsWorkflowPlaceholder,
  interpolateTemplate,
  type TemplateContext,
} from "./webhookPolicy.js";

const FAILURE_MESSAGE_MAX = 4_096;
const COMMAND_ENV_VALUE_MAX = 16 * 1024;
const COMMAND_ENV_TOTAL_MAX = 28 * 1024;

/** What running one step left behind; the runner writes each of these to the store. */
export type StepResult =
  | { kind: "completed"; output: string; threadId: string | null }
  | { kind: "retrying"; failure: Failure; output: string; delayMinutes: number }
  | { kind: "failed"; failure: Failure; output: string | null }
  | { kind: "awaiting_human"; question: HumanQuestion }
  | { kind: "paused"; failure: Failure; threadId: string | null };

export interface StepInput {
  workflow: WorkflowDefinition;
  run: WorkflowRun;
  step: WorkflowStep;
  /** Attempt number this execution is, counting the current one. */
  attempts: number;
  /** Checkout a command step runs in: the project's own directory. */
  cwd: string;
  signal: AbortSignal;
  /** The OS the command runs on, which decides how its shell expands variables. */
  platform: NodeJS.Platform;
  threads: ThreadServicePort;
  checkRunner: CheckCommandRunner;
  newId: () => string;
  now: () => string;
  /** Reports the thread an agent step just created so the UI can open it while it runs. */
  onThread: (threadId: string, index: number) => void;
}

/** Runs one step of a workflow and reports what happened; it never touches the store. */
export async function executeStep(input: StepInput, index: number): Promise<StepResult> {
  switch (input.step.kind) {
    case "command":
      return runCommandStep(input);
    case "agent":
      return runAgentStep(input, index);
    case "approval":
      return runApprovalStep(input);
  }
}

async function runCommandStep(input: StepInput): Promise<StepResult> {
  if (input.step.kind !== "command") throw new Error("unreachable");
  const step = input.step;
  if (containsWorkflowPlaceholder(step.command)) {
    return { kind: "failed", failure: failureNote(placeholderNote(input.platform)), output: null };
  }
  const problem = commandStepProblem(step.command, input.platform);
  if (problem !== null) return { kind: "failed", failure: failureNote(problem), output: null };
  const result = await input.checkRunner.run(input.cwd, step.command, {
    signal: input.signal,
    timeoutMs: step.timeoutMs,
    env: commandEnv(input.run),
  });
  // A passing result means the command really finished, even if shutdown began a moment later.
  if (result.passed) {
    return { kind: "completed", output: result.tail, threadId: null };
  }
  if (input.signal.aborted)
    return { kind: "paused", failure: failureNote("Interrupted"), threadId: null };
  const failure = commandFailure(step.command, result, step.timeoutMs);
  const delayMinutes = step.retryDelaysMinutes[input.attempts - 1];
  if (delayMinutes === undefined) return { kind: "failed", failure, output: result.tail };
  return { kind: "retrying", failure, output: result.tail, delayMinutes };
}

async function runAgentStep(input: StepInput, index: number): Promise<StepResult> {
  if (input.step.kind !== "agent") throw new Error("unreachable");
  if (input.signal.aborted) {
    return { kind: "paused", failure: failureNote("Interrupted"), threadId: null };
  }
  const step = input.step;
  const prompt = interpolateTemplate(step.prompt, templateContext(input.run));
  let threadId: string | null = null;
  try {
    const thread = await input.threads.create({
      projectId: input.run.projectId,
      profileId: step.modelRef.profileId,
      model: {
        model: step.modelRef.model,
        ...(step.modelRef.effort === undefined ? {} : { effort: step.modelRef.effort }),
      },
      mode: step.mode,
      title: `${input.workflow.name} · ${step.title}`,
      worktree: step.useWorktree ? {} : null,
    });
    if (input.signal.aborted) {
      await input.threads.delete({ threadId: thread.id }).catch(() => undefined);
      return { kind: "paused", failure: failureNote("Interrupted"), threadId: null };
    }
    threadId = thread.id;
    input.onThread(thread.id, index);
    const outcome = await input.threads.runTeamTurn(
      thread.id,
      { text: prompt, attachments: [] },
      { signal: input.signal },
    );
    if (input.signal.aborted)
      return { kind: "paused", failure: failureNote("Interrupted"), threadId };
    if (outcome.status === "completed") {
      return { kind: "completed", output: outcome.finalText, threadId };
    }
    return {
      kind: "paused",
      failure: outcome.failure ?? failureNote(`The agent turn was ${outcome.status}`),
      threadId,
    };
  } catch (error) {
    if (input.signal.aborted)
      return { kind: "paused", failure: failureNote("Interrupted"), threadId };
    return { kind: "paused", failure: failureNote(describeError(error)), threadId };
  }
}

function runApprovalStep(input: StepInput): StepResult {
  if (input.step.kind !== "approval") throw new Error("unreachable");
  const step = input.step;
  const now = input.now();
  const question: HumanQuestion = {
    id: input.newId(),
    workflowRunId: input.run.id,
    workflowId: input.workflow.id,
    workflowName: input.workflow.name,
    stepId: step.id,
    title: step.title,
    prompt: interpolateTemplate(step.prompt, templateContext(input.run)),
    kind: step.questionKind,
    choices: step.choices,
    requireReason: step.requireReason,
    status: "open",
    answer: null,
    reason: null,
    createdAt: now,
    resolvedAt: null,
  };
  return { kind: "awaiting_human", question };
}

/** What a step hands to later steps. A step that failed keeps its output only for the owner. */
function passedOutput(state: WorkflowStepState | undefined): string | null {
  return state?.status === "completed" ? state.output : null;
}

/** Everything a step template may interpolate from the run's checkpointed state. */
export function templateContext(run: WorkflowRun): TemplateContext {
  const outputs: Record<string, string> = {};
  for (const state of run.stepStates) {
    const output = passedOutput(state);
    if (output !== null) outputs[state.stepId] = output;
  }
  const headers = Object.keys(run.headers).length > 0 ? run.headers : null;
  return {
    input: run.input,
    prevOutput: passedOutput(run.stepStates[run.stepIndex - 1]),
    stepOutputs: outputs,
    headers,
    // The run stores the framed payload, so {{body}} is always delimited untrusted data.
    body: run.input,
  };
}

/**
 * Exposes workflow run data to command steps safely as environment variables rather than shell text.
 * NUL characters, as in the UTF-16 output of some Windows tools, are left out: a process with one in
 * its environment does not start.
 */
export function commandEnv(run: WorkflowRun): Record<string, string> {
  const env: Record<string, string> = {
    CHORUS_WORKFLOW_RUN_ID: run.id,
  };
  let remaining = COMMAND_ENV_TOTAL_MAX - run.id.length;
  const setBounded = (key: string, value: string): void => {
    if (remaining <= 0) return;
    const clipped = value.replaceAll("\0", "").slice(0, Math.min(COMMAND_ENV_VALUE_MAX, remaining));
    env[key] = clipped;
    remaining -= key.length + clipped.length;
  };
  if (run.input !== "") setBounded("CHORUS_INPUT", run.input);
  const previous = passedOutput(run.stepStates[run.stepIndex - 1]);
  if (previous !== null) setBounded("CHORUS_PREV_OUTPUT", previous);
  for (const state of run.stepStates) {
    const output = passedOutput(state);
    if (output === null) continue;
    const safeId = state.stepId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    if (safeId !== "") setBounded(`CHORUS_STEP_${safeId}_OUTPUT`, output);
  }
  return env;
}

/** The answer a human gave, with their written reason when they gave one. */
export function answerOutput(answer: string, reason: string | null): string {
  return reason === null || reason.trim() === "" ? answer : `${answer}\n${reason}`;
}

/** A failure note for something that is not a provider failure. */
export function failureNote(message: string): Failure {
  return {
    class: "unknown",
    message: message.slice(0, FAILURE_MESSAGE_MAX),
    retryable: true,
  };
}

function commandFailure(command: string, result: CheckRunResult, timeoutMs: number): Failure {
  const why =
    result.timedOut === true
      ? `was stopped after ${Math.round(timeoutMs / 1000)} seconds`
      : result.error !== undefined
        ? `failed: ${result.error}`
        : `failed with ${result.exitCode === null ? "no exit code" : `exit code ${result.exitCode}`}`;
  return failureNote(`Command "${command}" ${why}`);
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
