import type {
  Project,
  RequestState,
  Run,
  Thread,
  ThreadItem,
  TeamMessage,
  TeamRun,
  TeamTask,
  TurnItem,
} from "@chorus/core";
import type { z } from "zod";

export type StreamKey = "shell" | `thread:${string}` | `team:${string}`;

/** One row of the change feed. `payload` is the whole event object (e.g. a ThreadEvent). */
export interface StoredEvent {
  /** Strictly increasing across every stream. */
  seq: number;
  stream: StreamKey;
  /** ISO-8601, taken from the store's clock when the event was appended. */
  at: string;
  type: string;
  payload: unknown;
}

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

/** Persisted projections are the source of truth; the event table is a resumable change feed. */
export interface StoreReader {
  getProject(id: string): Project | null;
  listProjects(): Project[];

  getThread(id: string): Thread | null;
  listThreads(filter: ThreadFilter): Thread[];

  getRun(id: string): Run | null;
  /** Newest first. */
  listRuns(threadId: string, page: { beforeOrdinal?: number; limit: number }): Run[];

  /** Ordered by run ordinal, then by the first insertion of each item. */
  listItems(runIds: string[]): ThreadItem[];

  getRequest(threadId: string, requestId: string): RequestState | null;
  listRequests(threadId: string, filter: RequestFilter): RequestState[];

  getTeamRun(id: string): TeamRun | null;
  /** Newest first. */
  listTeamRuns(filter: TeamRunFilter): TeamRun[];
  listTeamTasks(runId: string): TeamTask[];
  /** The last `limit` messages, oldest first. */
  listTeamMessages(runId: string, page: { limit: number }): TeamMessage[];

  getValue<T>(key: string, schema: z.ZodType<T>): T | null;

  /** Highest seq of the stream, or 0 when it never had an event. */
  headSeq(stream: StreamKey): number;
  /** Highest seq of the stream that pruning removed, or 0. */
  prunedThrough(stream: StreamKey): number;
  /** Events after `afterSeq`; `complete` is false when a limit cut the list short. */
  readEvents(
    stream: StreamKey,
    afterSeq: number,
    limits: EventLimits,
  ): { events: StoredEvent[]; complete: boolean };
}

export interface StoreWriter extends StoreReader {
  putProject(project: Project): void;
  deleteProject(id: string): void;

  putThread(thread: Thread): void;
  /** Also deletes the thread's runs, items and requests. */
  deleteThread(id: string): void;

  putRun(run: Run): void;
  /** Upsert by (runId, item.id); an existing item keeps its position. */
  putItem(threadId: string, runId: string, item: TurnItem): void;
  putRequest(request: RequestState): void;

  putTeamRun(run: TeamRun): void;
  putTeamTask(task: TeamTask): void;
  putTeamMessage(message: TeamMessage): void;

  setValue(key: string, value: unknown): void;

  /** Takes the next global seq and stamps the event with the store's clock. */
  appendEvent(stream: StreamKey, event: { type: string }): StoredEvent;
}

export interface Store extends StoreReader {
  /** Synchronous; rolls back every write and appended event when `fn` throws. */
  transaction<T>(fn: (tx: StoreWriter) => T): T;
  /** Deletes events with `at < olderThan`, records each stream's pruned-through seq, returns the count. */
  pruneEvents(olderThan: string): number;
  close(): void;
}
