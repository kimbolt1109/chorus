import { z } from "zod";

import {
  HumanQuestionSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
} from "./workflowModel.js";
import { ScheduleDeliverySchema, ScheduledTaskSchema } from "./scheduleModel.js";

export const AutomationSnapshotSchema = z.object({
  workflows: z.array(WorkflowDefinitionSchema),
  runs: z.array(WorkflowRunSchema),
  questions: z.array(HumanQuestionSchema),
  schedules: z.array(ScheduledTaskSchema),
  deliveries: z.array(ScheduleDeliverySchema),
});
export type AutomationSnapshot = z.infer<typeof AutomationSnapshotSchema>;

export const AutomationEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("workflow.upserted"), workflow: WorkflowDefinitionSchema }),
  z.object({ type: z.literal("workflow.removed"), workflowId: z.string() }),
  z.object({ type: z.literal("workflowRun.upserted"), run: WorkflowRunSchema }),
  z.object({ type: z.literal("workflowRun.removed"), runId: z.string() }),
  z.object({ type: z.literal("question.upserted"), question: HumanQuestionSchema }),
  z.object({ type: z.literal("schedule.upserted"), schedule: ScheduledTaskSchema }),
  z.object({ type: z.literal("schedule.removed"), taskId: z.string() }),
  z.object({ type: z.literal("delivery.added"), delivery: ScheduleDeliverySchema }),
]);
export type AutomationEvent = z.infer<typeof AutomationEventSchema>;
