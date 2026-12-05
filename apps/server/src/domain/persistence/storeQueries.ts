import type { RequestState } from "@chorus/core";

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
