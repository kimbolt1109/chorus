import type {
  AutomationEvent,
  AutomationSnapshot,
  ScheduledTask,
  WorkflowDefinition,
} from "@chorus/core";

import { HIDDEN_WEBHOOK_TOKEN } from "@/domain/automation/webhookPolicy.js";
import type { StreamFrame } from "@/domain/streams/streamHub.js";

/*
 * A webhook's token and signing secret are all it takes to fire it, and a fired hook runs commands
 * and agents. A device without write access is shown the definitions without them.
 */

const HIDDEN = { token: HIDDEN_WEBHOOK_TOKEN, hmacSecret: null };

type OpenFrame = Exclude<StreamFrame, { kind: "end" }>;

export function hideWorkflowSecrets(workflow: WorkflowDefinition): WorkflowDefinition {
  const triggers = workflow.triggers.map((trigger) =>
    trigger.kind === "webhook" ? { ...trigger, ...HIDDEN } : trigger,
  );
  return { ...workflow, triggers };
}

export function hideScheduleSecrets(task: ScheduledTask): ScheduledTask {
  if (task.schedule.kind !== "webhook") return task;
  return { ...task, schedule: { ...task.schedule, ...HIDDEN } };
}

/** The same for what the "automation" stream sends: its opening snapshot and each live event. */
export function hideFrameSecrets(frame: OpenFrame): OpenFrame {
  if (frame.kind === "event") {
    return { ...frame, event: hideEventSecrets(frame.event as AutomationEvent) };
  }
  if (frame.kind !== "snapshot") return frame;
  const data = frame.data as AutomationSnapshot;
  return {
    ...frame,
    data: {
      ...data,
      workflows: data.workflows.map(hideWorkflowSecrets),
      schedules: data.schedules.map(hideScheduleSecrets),
    },
  };
}

function hideEventSecrets(event: AutomationEvent): AutomationEvent {
  if (event.type === "workflow.upserted") {
    return { ...event, workflow: hideWorkflowSecrets(event.workflow) };
  }
  if (event.type === "schedule.upserted") {
    return { ...event, schedule: hideScheduleSecrets(event.schedule) };
  }
  return event;
}
