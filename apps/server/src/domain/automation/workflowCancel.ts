import type { HumanQuestion, WorkflowRun } from "@chorus/core";

import type { StoreWriter } from "@/domain/persistence/store.js";

import { emitQuestion, emitRun } from "./automationEvents.js";
import { compareText, isTerminalStep } from "./workflowRuns.js";

/** Ends a stored run, its open steps and its open questions as cancelled. */
export function cancelStoredRun(tx: StoreWriter, runId: string, now: string): void {
  const current = tx.getWorkflowRun(runId);
  if (current === null) return;
  const next: WorkflowRun = {
    ...current,
    status: "cancelled",
    updatedAt: now,
    stepStates: current.stepStates.map((state) =>
      isTerminalStep(state.status) ? state : { ...state, status: "cancelled", endedAt: now },
    ),
  };
  tx.putWorkflowRun(next);
  emitRun(tx, next);
  for (const question of tx.listHumanQuestions({ workflowRunId: runId, status: "open" })) {
    const cancelled: HumanQuestion = { ...question, status: "cancelled", resolvedAt: now };
    tx.putHumanQuestion(cancelled);
    emitQuestion(tx, cancelled);
  }
}

/**
 * The runs a timer started that wait for room under the workflow's cap, oldest first. A workflow
 * keeps at most one: the slots of one stuck night would otherwise all run the next morning.
 */
export function waitingTimedRuns(activeRuns: readonly WorkflowRun[]): WorkflowRun[] {
  return activeRuns
    .filter(
      (run) =>
        run.status === "queued" && (run.triggerKind === "interval" || run.triggerKind === "daily"),
    )
    .sort((left, right) => compareText(left.createdAt, right.createdAt));
}

/** Cancels a workflow's waiting timed runs after the first `keep`; returns how many. */
export function cancelWaitingTimedRuns(
  tx: StoreWriter,
  workflowId: string,
  keep: number,
  now: string,
): number {
  const surplus = waitingTimedRuns(tx.listWorkflowRuns({ workflowId, activeOnly: true })).slice(
    keep,
  );
  for (const run of surplus) cancelStoredRun(tx, run.id, now);
  return surplus.length;
}
