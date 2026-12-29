import type { RequestState, RunStatus } from "@chorus/core";

/** A run in one of these has not ended: it waits its turn, works, or waits for an answer. */
export const UNFINISHED_RUN_STATUSES: readonly RunStatus[] = ["queued", "running", "waiting"];

export interface ThreadFilter {
  projectId?: string;
  includeArchived: boolean;
  /** When true only archived threads are returned, whatever `includeArchived` says. */
  archivedOnly?: boolean;
}

export interface TeamRunFilter {
  projectId?: string;
  /** Active means the status is not completed, failed or cancelled. */
  activeOnly?: boolean;
  limit?: number;
}

export interface RequestFilter {
  status?: RequestState["status"];
  runIds?: string[];
}

export interface EventLimits {
  maxEvents: number;
  maxBytes: number;
}

export interface WorkflowRunFilter {
  workflowId?: string;
  /** Active means the status is not completed, failed or cancelled. */
  activeOnly?: boolean;
  /** Newest runs; no limit means every matching run. */
  limit?: number;
}

export interface HumanQuestionFilter {
  status?: "open" | "answered" | "cancelled";
  workflowRunId?: string;
}

export interface ScheduleDeliveryFilter {
  taskId?: string;
  /** Keeps the newest deliveries, which is what the log shows first. */
  limit: number;
}
