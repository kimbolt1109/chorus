import type {
  BackendCli,
  HumanQuestion,
  Project,
  RequestState,
  Run,
  ScheduleDelivery,
  ScheduledTask,
  Thread,
  ThreadItem,
  TeamMessage,
  TeamRun,
  TeamTask,
  Timer,
  TurnItem,
  WorkflowDefinition,
  WorkflowRun,
} from "@chorus/core";
import type { z } from "zod";

import type { StoredBackend, StoredBackendSelection } from "@/domain/backends/storedBackend.js";
import type {
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
} from "@/domain/usage/externalUsage.js";

import type {
  EventLimits,
  HumanQuestionFilter,
  RequestFilter,
  ScheduleDeliveryFilter,
  TeamRunFilter,
  ThreadFilter,
  WorkflowRunFilter,
} from "./storeQueries.js";

export type StreamKey =
  | "shell"
  | `thread:${string}`
  | `team:${string}`
  | "automation"
  /** Holds no events: a change is sent as a new snapshot. */
  | "preferences";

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

/** One settled turn's token usage, kept so `/usage` can report history and cost. */
export interface UsageRecord {
  /** The run id: one record per settled run. */
  id: string;
  /** ISO-8601, taken from the store's clock when the turn settled. */
  recordedAt: string;
  profileId: string;
  providerKind: string;
  /** The model the CLI names, e.g. "opus" or "gpt-6.2-sol". */
  model: string;
  threadId: string;
  runId: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/** How much room the database file takes and how much it could give back. */
export interface DbStats {
  sizeBytes: number;
  reclaimableBytes: number;
  eventCount: number;
  usageRecordCount: number;
}

/**
 * Persisted projections are the source of truth; the event table is a resumable change feed.
 *
 * A row can be damaged or written by a newer version. Asking for that one row throws. A list leaves
 * it out, so one bad row cannot stop the server; the row stays stored as it is.
 */
export interface StoreReader {
  getProject(id: string): Project | null;
  listProjects(): Project[];

  getThread(id: string): Thread | null;
  listThreads(filter: ThreadFilter): Thread[];

  getRun(id: string): Run | null;
  /**
   * The run that has the message a client gave this id: it began the run, or it joined one of the
   * thread's newest runs while that was at work. One that was stopped, failed or cut off by a restart
   * is not it: whoever sends the message again wants it to run.
   */
  findRunOfMessage(threadId: string, clientMessageId: string): string | null;
  /** Newest first. */
  listRuns(threadId: string, page: { beforeOrdinal?: number; limit: number }): Run[];
  /** The highest ordinal a run of the thread has, readable or not; 0 when there is no run. */
  lastRunOrdinal(threadId: string): number;

  /** Every run of any thread that has not ended, by thread and then oldest first. */
  listUnfinishedRuns(): Run[];
  /** Every run of any thread, ended or not, that has an item which has not ended. */
  listRunsWithUnfinishedItems(): Array<{ threadId: string; runId: string }>;

  /** Ordered by run ordinal, then by the first insertion of each item. */
  listItems(runIds: string[]): ThreadItem[];
  /** Bytes of stored JSON per run, with its items and requests, found without reading them. */
  measureRuns(runIds: string[]): Map<string, number>;
  /**
   * The newest items of a run that fit in `maxBytes`, at least one, in order. Older items that
   * have not ended, or that a returned item is nested under, are added even past the limit.
   * `omitted` counts the others.
   */
  listNewestItems(runId: string, maxBytes: number): { items: ThreadItem[]; omitted: number };

  getRequest(threadId: string, requestId: string): RequestState | null;
  listRequests(threadId: string, filter: RequestFilter): RequestState[];

  /** The items of one type in a run, in order. The others are not decoded, which is most of the cost. */
  listItemsOfType<T extends TurnItem["type"]>(
    runId: string,
    type: T,
  ): Array<Extract<TurnItem, { type: T }>>;

  getTeamRun(id: string): TeamRun | null;
  /** Newest first. */
  listTeamRuns(filter: TeamRunFilter): TeamRun[];
  listTeamTasks(runId: string): TeamTask[];
  /** The last `limit` messages, oldest first. */
  listTeamMessages(runId: string, page: { limit: number }): TeamMessage[];

  getValue<T>(key: string, schema: z.ZodType<T>): T | null;

  getWorkflow(id: string): WorkflowDefinition | null;
  listWorkflows(): WorkflowDefinition[];

  getWorkflowRun(id: string): WorkflowRun | null;
  /** Newest first. */
  listWorkflowRuns(filter: WorkflowRunFilter): WorkflowRun[];

  getHumanQuestion(id: string): HumanQuestion | null;
  /** Open questions first, then newest first. */
  listHumanQuestions(filter: HumanQuestionFilter): HumanQuestion[];

  getScheduledTask(id: string): ScheduledTask | null;
  listScheduledTasks(): ScheduledTask[];
  /** Newest first; `limit` keeps the newest deliveries. */
  listScheduleDeliveries(filter: ScheduleDeliveryFilter): ScheduleDelivery[];

  /** Newest first: every record settled at or after `sinceIso`. */
  listUsageRecords(sinceIso: string): UsageRecord[];
  /** How many usage records are older than `olderThanIso`, which a reclaim would delete. */
  countUsageRecords(olderThanIso: string): number;

  /** `sizeBytes` counts used pages, `reclaimableBytes` the free pages a VACUUM gives back. */
  readDbStats(): DbStats;
  /** How many events are older than `olderThanIso`, which a prune would delete. */
  countEvents(olderThanIso: string): number;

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

/** Unlike the store's own lists, a list read in a transaction throws when a row cannot be read. */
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

  putWorkflow(workflow: WorkflowDefinition): void;
  /** Also deletes the workflow's runs and human questions. */
  deleteWorkflow(id: string): void;
  putWorkflowRun(run: WorkflowRun): void;
  putHumanQuestion(question: HumanQuestion): void;

  putScheduledTask(task: ScheduledTask): void;
  /** Also deletes the task's deliveries. */
  deleteScheduledTask(id: string): void;
  putScheduleDelivery(delivery: ScheduleDelivery): void;

  putUsageRecord(record: UsageRecord): void;
  /** Deletes usage records recorded before `olderThanIso`, returns the count. */
  pruneUsageRecords(olderThanIso: string): number;

  setValue(key: string, value: unknown): void;

  /** Takes the next global seq and stamps the event with the store's clock. */
  appendEvent(stream: StreamKey, event: { type: string }): StoredEvent;
}

export interface Store extends StoreReader {
  /** Synchronous; rolls back every write and appended event when `fn` throws. */
  transaction<T>(fn: (tx: StoreWriter) => T): T;
  /** Deletes events with `at < olderThan`, records each stream's pruned-through seq, returns the count. */
  pruneEvents(olderThan: string): number;
  /** Which of these ids any stored message, prompt or setting names, queued messages included. */
  findMentionedIds(ids: ReadonlySet<string>): Set<string>;
  /** Compacts the database file and empties its log; must run outside a transaction. */
  vacuum(): void;
  /** How many different rows lists have left out, being unreadable, since the server started. */
  unreadableRowCount(): number;

  /**
   * Inserts rows in one write; a row with the same source and messageKey replaces the stored one.
   * Must run outside a transaction.
   */
  upsertExternalUsage(rows: readonly ExternalUsageRow[]): void;
  /** Rows with `at` on or after `sinceIso`, oldest first; all rows when null. */
  listExternalUsage(sinceIso: string | null): ExternalUsageRow[];
  /** The same rows one at a time, read as they are consumed. Do not write to the store meanwhile. */
  iterateExternalUsage(sinceIso: string | null): Iterable<ExternalUsageRow>;
  getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null;
  saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void;

  /** Remembers that Chorus started this session. Recording the same session again changes nothing. */
  recordProviderSession(entry: {
    source: ExternalUsageSource;
    sessionId: string;
    threadId: string;
    at: string;
  }): void;
  listProviderSessionIds(source: ExternalUsageSource): string[];
  /** When the first session was recorded, or null when none was. */
  earliestProviderSessionAt(): string | null;

  /**
   * Raised by one in every store method that inserts, updates or deletes a row of
   * `external_usage`, `usage_records` or `provider_sessions`; reading never raises it.
   */
  usageDataVersion(): number;

  /** Oldest first. */
  listBackends(): StoredBackend[];
  getBackend(id: string): StoredBackend | null;
  /** Inserts, or replaces the backend with the same id. */
  saveBackend(backend: StoredBackend): void;
  /** Also puts every tool that selected this backend back on its official account. */
  removeBackend(id: string): void;
  getBackendSelection(cli: BackendCli): StoredBackendSelection | null;
  saveBackendSelection(selection: StoredBackendSelection): void;

  /** Oldest first. */
  listTimers(): Timer[];
  getTimer(id: string): Timer | null;
  /** Inserts, or replaces the timer with the same id. */
  saveTimer(timer: Timer): void;
  removeTimer(id: string): void;

  close(): void;
}
