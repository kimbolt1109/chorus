import type { AutomationEvent, AutomationSnapshot } from "./automationStreams.js";

/** Deliveries kept in the snapshot; older ones are dropped as new ones arrive. */
export const AUTOMATION_DELIVERY_LIMIT = 200;

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function upsertById<T extends { id: string }>(list: readonly T[], next: T): T[] {
  const index = list.findIndex((entry) => entry.id === next.id);
  if (index === -1) return [...list, next];
  return list.map((entry, position) => (position === index ? next : entry));
}

function removeWhere<T>(list: readonly T[], isRemoved: (entry: T) => boolean): readonly T[] {
  return list.some(isRemoved) ? list.filter((entry) => !isRemoved(entry)) : list;
}

/**
 * Applies one automation stream event. Pure, immutable and idempotent: applying the same
 * event twice yields the same snapshot, exactly like the shell and team reducers.
 */
export function applyAutomationEvent(
  state: AutomationSnapshot,
  event: AutomationEvent,
): AutomationSnapshot {
  switch (event.type) {
    case "workflow.upserted":
      return {
        ...state,
        workflows: upsertById(state.workflows, event.workflow).sort(
          (a, b) =>
            compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id),
        ),
      };
    case "workflow.removed": {
      const workflows = removeWhere(
        state.workflows,
        (workflow) => workflow.id === event.workflowId,
      );
      const runs = removeWhere(state.runs, (run) => run.workflowId === event.workflowId);
      const questions = removeWhere(
        state.questions,
        (question) => question.workflowId === event.workflowId,
      );
      return workflows === state.workflows && runs === state.runs && questions === state.questions
        ? state
        : {
            ...state,
            workflows: [...workflows],
            runs: [...runs],
            questions: [...questions],
          };
    }
    case "workflowRun.upserted":
      return {
        ...state,
        runs: upsertById(state.runs, event.run).sort(
          (a, b) => compareText(b.createdAt, a.createdAt) || compareText(a.id, b.id),
        ),
      };
    case "workflowRun.removed": {
      const runs = removeWhere(state.runs, (run) => run.id === event.runId);
      const questions = removeWhere(
        state.questions,
        (question) => question.workflowRunId === event.runId,
      );
      return runs === state.runs && questions === state.questions
        ? state
        : { ...state, runs: [...runs], questions: [...questions] };
    }
    case "question.upserted":
      return {
        ...state,
        questions: upsertById(state.questions, event.question).sort(
          (a, b) =>
            Number(b.status === "open") - Number(a.status === "open") ||
            compareText(b.createdAt, a.createdAt) ||
            compareText(a.id, b.id),
        ),
      };
    case "schedule.upserted":
      return {
        ...state,
        schedules: upsertById(state.schedules, event.schedule).sort(
          (a, b) =>
            compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id),
        ),
      };
    case "schedule.removed": {
      const schedules = removeWhere(state.schedules, (task) => task.id === event.taskId);
      const deliveries = removeWhere(
        state.deliveries,
        (delivery) => delivery.taskId === event.taskId,
      );
      return schedules === state.schedules && deliveries === state.deliveries
        ? state
        : { ...state, schedules: [...schedules], deliveries: [...deliveries] };
    }
    case "delivery.added": {
      if (state.deliveries.some((delivery) => delivery.id === event.delivery.id)) return state;
      const deliveries = [...state.deliveries, event.delivery]
        .sort((a, b) => compareText(a.at, b.at) || compareText(a.id, b.id))
        .slice(-AUTOMATION_DELIVERY_LIMIT);
      return { ...state, deliveries };
    }
  }
}
