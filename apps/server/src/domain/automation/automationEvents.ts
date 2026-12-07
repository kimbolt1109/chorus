import type {
  AutomationEvent,
  HumanQuestion,
  ScheduleDelivery,
  ScheduledTask,
  WorkflowDefinition,
  WorkflowRun,
} from "@chorus/core";

import type { StoreWriter } from "@/domain/persistence/store.js";

/** The one stream every automation change is appended to; the UI subscribes to it. */
export const AUTOMATION_STREAM = "automation";

function append(tx: StoreWriter, event: AutomationEvent): void {
  tx.appendEvent(AUTOMATION_STREAM, event);
}

export function emitWorkflow(tx: StoreWriter, workflow: WorkflowDefinition): void {
  append(tx, { type: "workflow.upserted", workflow });
}

export function emitWorkflowRemoved(tx: StoreWriter, workflowId: string): void {
  append(tx, { type: "workflow.removed", workflowId });
}

export function emitRun(tx: StoreWriter, run: WorkflowRun): void {
  append(tx, { type: "workflowRun.upserted", run });
}

export function emitQuestion(tx: StoreWriter, question: HumanQuestion): void {
  append(tx, { type: "question.upserted", question });
}

export function emitSchedule(tx: StoreWriter, task: ScheduledTask): void {
  append(tx, { type: "schedule.upserted", schedule: task });
}

export function emitScheduleRemoved(tx: StoreWriter, taskId: string): void {
  append(tx, { type: "schedule.removed", taskId });
}

export function emitDelivery(tx: StoreWriter, delivery: ScheduleDelivery): void {
  append(tx, { type: "delivery.added", delivery });
}
