import type { Failure, WorkflowRun, WorkflowStepState } from "@chorus/core";

import { isTerminalRun, isTerminalStep } from "./workflowRuns.js";
import type { StepResult } from "./workflowSteps.js";

type CompletedStep = Extract<StepResult, { kind: "completed" }>;

/** The run with its current step done: it moves to the next one, or ends with the last. */
export function withStepCompleted(
  run: WorkflowRun,
  result: CompletedStep,
  now: string,
): WorkflowRun {
  if (isTerminalRun(run.status)) return run;
  const stepIndex = run.stepIndex + 1;
  const done = stepIndex >= run.stepStates.length;
  return {
    ...patchCurrentStep(run, (state) => ({
      ...state,
      status: "completed",
      output: result.output,
      threadId: result.threadId ?? state.threadId,
      endedAt: now,
      failure: null,
      nextRetryAt: null,
    })),
    stepIndex,
    ...(done ? { status: "completed", failure: null } : {}),
  };
}

export function withRunFailed(
  run: WorkflowRun,
  failure: Failure,
  output: string | null,
  now: string,
): WorkflowRun {
  const failed = patchCurrentStep(run, (state) =>
    isTerminalStep(state.status)
      ? state
      : { ...state, status: "failed", failure, output, endedAt: now },
  );
  return { ...failed, status: "failed", failure };
}

export function withRunPaused(
  run: WorkflowRun,
  failure: Failure,
  threadId: string | null,
): WorkflowRun {
  const paused = patchCurrentStep(run, (state) =>
    isTerminalStep(state.status)
      ? state
      : { ...state, status: "paused", failure, threadId: threadId ?? state.threadId },
  );
  return { ...paused, status: "paused", failure };
}

/** The run ready to go on from its checkpoint: a step that is not done starts again. */
export function withRunResumed(run: WorkflowRun): WorkflowRun {
  const resumed = patchCurrentStep(run, (state) =>
    state.status === "completed"
      ? state
      : { ...state, status: "pending", nextRetryAt: null, failure: null, endedAt: null },
  );
  return { ...resumed, status: "running", failure: null };
}

function patchCurrentStep(
  run: WorkflowRun,
  patch: (state: WorkflowStepState) => WorkflowStepState,
): WorkflowRun {
  const stepStates = run.stepStates.map((state, index) =>
    index === run.stepIndex ? patch(state) : state,
  );
  return { ...run, stepStates };
}
