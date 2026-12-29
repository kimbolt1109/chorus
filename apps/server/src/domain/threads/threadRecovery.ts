import {
  AppError,
  ProviderError,
  type Failure,
  type RequestState,
  type Run,
  type ShellEvent,
  type Thread,
  type ThreadEvent,
  type ThreadStatus,
  type TurnItem,
} from "@chorus/core";

import type { Store, StoreReader, StoreWriter, StreamKey } from "@/domain/persistence/store.js";
import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

const ACTIVE_THREAD_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "running",
  "waiting",
]);
const RUN_PAGE_SIZE = 200;

const SERVER_RESTART_FAILURE: Failure = {
  class: "transport_error",
  message: "Interrupted because the server restarted before the turn finished",
  code: "server_restarted",
  retryable: true,
};

export function threadStreamKey(threadId: string): StreamKey {
  return `thread:${threadId}`;
}

export function emitThreadEvent(tx: StoreWriter, threadId: string, event: ThreadEvent): void {
  tx.appendEvent(threadStreamKey(threadId), event);
}

export function emitShellEvent(tx: StoreWriter, event: ShellEvent): void {
  tx.appendEvent("shell", event);
}

export function emitThreadUpsert(tx: StoreWriter, thread: Thread): void {
  emitThreadEvent(tx, thread.id, { type: "thread.upserted", thread });
  if (!thread.archived) {
    emitShellEvent(tx, { type: "thread.upserted", thread });
  }
}

export function isActiveThreadStatus(status: ThreadStatus): boolean {
  return ACTIVE_THREAD_STATUSES.has(status);
}

export function classifyRuntimeFailure(error: unknown, fallbackMessage: string): Failure {
  if (error instanceof ProviderError) return error.failure;
  if (error instanceof AppError) {
    const failureClass: Failure["class"] =
      error.code === "validation" || error.code === "unsupported"
        ? "validation_error"
        : "transport_error";
    return {
      class: failureClass,
      message: error.message.slice(0, 4096),
      code: error.code,
      retryable: error instanceof StoreRefusedError,
    };
  }
  const detail = error instanceof Error ? error.message : error === undefined ? "" : String(error);
  const message = detail === "" ? fallbackMessage : `${fallbackMessage}: ${detail}`;
  return {
    class: "transport_error",
    message: message.slice(0, 4096),
    retryable: true,
  };
}

export function listAllRunsAscending(
  store: Pick<StoreReader, "listRuns">,
  threadId: string,
): Run[] {
  const collected: Run[] = [];
  let beforeOrdinal: number | undefined;
  for (;;) {
    const page = store.listRuns(
      threadId,
      beforeOrdinal === undefined
        ? { limit: RUN_PAGE_SIZE }
        : { beforeOrdinal, limit: RUN_PAGE_SIZE },
    );
    collected.push(...page);
    if (page.length < RUN_PAGE_SIZE) break;
    const oldest = page.at(-1);
    if (oldest === undefined) break;
    beforeOrdinal = oldest.ordinal;
  }
  return collected.reverse();
}

export function settleOpenItems(
  tx: StoreWriter,
  threadId: string,
  runId: string,
  terminalStatus: "interrupted" | "failed",
  {
    reader = tx,
    goesOn = () => false,
  }: { reader?: Pick<StoreReader, "listItems">; goesOn?: (item: TurnItem) => boolean } = {},
): void {
  const stream = threadStreamKey(threadId);
  for (const entry of reader.listItems([runId])) {
    if (entry.item.status !== "running" && entry.item.status !== "pending") continue;
    if (goesOn(entry.item)) continue;
    const settled = settleItem(entry.item, terminalStatus);
    tx.putItem(threadId, runId, settled);
    const event: ThreadEvent = { type: "item.upserted", runId, item: settled };
    tx.appendEvent(stream, event);
  }
}

export function cancelOpenRequests(
  tx: StoreWriter,
  threadId: string,
  now: string,
  runId?: string,
  reader: Pick<StoreReader, "listRequests"> = tx,
): void {
  const stream = threadStreamKey(threadId);
  const open = reader.listRequests(
    threadId,
    runId === undefined ? { status: "open" } : { status: "open", runIds: [runId] },
  );
  for (const request of open) {
    const cancelled: RequestState = {
      ...request,
      status: "cancelled",
      resolvedAt: request.resolvedAt ?? now,
    };
    tx.putRequest(cancelled);
    const event: ThreadEvent = { type: "request.upserted", request: cancelled };
    tx.appendEvent(stream, event);
  }
}

/**
 * Settles any threads, runs, items, or requests left mid-flight when a prior server stopped. It
 * lists through the store, not the transaction, so an unreadable row is left as it is and the
 * others are still settled.
 */
export function recoverThreadsOnStartup(
  store: Store,
  unitOfWork: UnitOfWork,
  clock: () => string,
): void {
  const unfinished = new Map<string, Run[]>();
  for (const run of store.listUnfinishedRuns()) {
    const runs = unfinished.get(run.threadId);
    if (runs === undefined) unfinished.set(run.threadId, [run]);
    else runs.push(run);
  }
  settleWorkOfEndedRuns(store, unitOfWork, unfinished);
  for (const thread of store.listThreads({ includeArchived: true })) {
    const runs = unfinished.get(thread.id) ?? [];
    const openRequests = store.listRequests(thread.id, { status: "open" });
    const hadAgents = (thread.agentsAtWork ?? 0) > 0;
    const threadNeedsRecovery =
      isActiveThreadStatus(thread.status) || thread.queuedCount > 0 || hadAgents;
    if (!threadNeedsRecovery && runs.length === 0 && openRequests.length === 0) continue;

    const now = clock();
    unitOfWork.run((tx) => {
      const latest = tx.getThread(thread.id);
      if (latest === null) return;
      const stream = threadStreamKey(latest.id);

      cancelOpenRequests(tx, latest.id, now, undefined, store);

      for (const run of runs) {
        settleOpenItems(tx, latest.id, run.id, "interrupted", { reader: store });
        const settledRun: Run = {
          ...run,
          status: "interrupted",
          failure: run.failure ?? SERVER_RESTART_FAILURE,
          endedAt: run.endedAt ?? now,
        };
        tx.putRun(settledRun);
        const runEvent: ThreadEvent = { type: "run.upserted", run: settledRun };
        tx.appendEvent(stream, runEvent);
      }

      const wasActive = isActiveThreadStatus(latest.status);
      const recoveredThread: Thread = {
        ...latest,
        status: wasActive ? "stopped" : latest.status,
        queuedCount: 0,
        ...(hadAgents ? { agentsAtWork: 0 } : {}),
        lastError: wasActive ? SERVER_RESTART_FAILURE : latest.lastError,
        updatedAt: now,
      };
      tx.putThread(recoveredThread);
      const threadEvent: ThreadEvent = { type: "thread.upserted", thread: recoveredThread };
      tx.appendEvent(stream, threadEvent);
      if (!recoveredThread.archived) {
        const shellEvent: ShellEvent = { type: "thread.upserted", thread: recoveredThread };
        tx.appendEvent("shell", shellEvent);
      }
    });
  }
}

/** Background agents outlive the turn that started them, so an ended run can have work still open. */
function settleWorkOfEndedRuns(
  store: Store,
  unitOfWork: UnitOfWork,
  unfinished: ReadonlyMap<string, readonly Run[]>,
): void {
  for (const { threadId, runId } of store.listRunsWithUnfinishedItems()) {
    if (unfinished.get(threadId)?.some((run) => run.id === runId) === true) continue;
    unitOfWork.run((tx) => {
      settleOpenItems(tx, threadId, runId, "interrupted", { reader: store });
    });
  }
}

function settleItem(item: TurnItem, status: "interrupted" | "failed"): TurnItem {
  if (item.type === "assistant_message" || item.type === "reasoning") {
    return { ...item, status, streaming: false };
  }
  return { ...item, status };
}
