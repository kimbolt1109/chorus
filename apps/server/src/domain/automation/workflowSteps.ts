import type {
  Failure,
  HumanQuestion,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStep,
} from "@chorus/core";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { interpolateTemplate, type TemplateContext } from "./webhookPolicy.js";

const FAILURE_MESSAGE_MAX = 4_096;

/** What running one step left behind; the runner writes each of these to the store. */
export type StepResult =
  | { kind: "completed"; output: string; threadId: string | null }
  | { kind: "retrying"; failure: Failure; delayMinutes: number }
  | { kind: "failed"; failure: Failure }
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
  const command = interpolateTemplate(step.command, templateContext(input.run));
  const result = await input.checkRunner.run(input.cwd, command, input.signal);
  if (input.signal.aborted)
    return { kind: "paused", failure: failureNote("Interrupted"), threadId: null };
  if (result.passed) {
    return { kind: "completed", output: result.tail, threadId: null };
  }
  const failure = commandFailure(command, result.exitCode);
  const delayMinutes = step.retryDelaysMinutes[input.attempts - 1];
  if (delayMinutes === undefined) return { kind: "failed", failure };
  return { kind: "retrying", failure, delayMinutes };
}

async function runAgentStep(input: StepInput, index: number): Promise<StepResult> {
  if (input.step.kind !== "agent") throw new Error("unreachable");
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

/** Everything a step template may interpolate from the run's checkpointed state. */
export function templateContext(run: WorkflowRun): TemplateContext {
  const outputs: Record<string, string> = {};
  for (const state of run.stepStates) {
    if (state.output !== null) outputs[state.stepId] = state.output;
  }
  const previous = run.stepStates[run.stepIndex - 1];
  return {
    input: run.input,
    prevOutput: previous?.output ?? null,
    stepOutputs: outputs,
    headers: null,
    // The run stores the framed payload, so {{body}} is always delimited untrusted data.
    body: run.input,
  };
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

function commandFailure(command: string, exitCode: number | null): Failure {
  const code = exitCode === null ? "no exit code" : `exit code ${exitCode}`;
  return {
    class: "unknown",
    message: `Command "${command}" failed with ${code}`.slice(0, FAILURE_MESSAGE_MAX),
    retryable: true,
  };
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
