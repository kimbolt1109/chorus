import type {
  RequestState,
  Run,
  RunStatus,
  RuntimeRequest,
  Thread,
  ThreadStatus,
} from "@chorus/core";

import type { StoreReader, StoreWriter } from "@/domain/persistence/store.js";

import { awakeThread, needsWake } from "./threadLifecycle.js";
import { emitThreadEvent, emitThreadUpsert } from "./threadRecovery.js";
import type { ActiveTurn, TurnEventContext } from "./threadTurnEvents.js";

type EndedRunStatus = "completed" | "interrupted" | "failed";

const STATUS_AFTER = {
  completed: "idle",
  interrupted: "stopped",
  failed: "error",
} satisfies Record<EndedRunStatus, ThreadStatus>;

/**
 * What a thread is once its turn has ended: still waiting while a background agent's question is
 * open, or else what the turn left behind.
 */
export function statusAfterTurn(
  store: Pick<StoreReader, "listRequests">,
  threadId: string,
  ended: EndedRunStatus,
): ThreadStatus {
  return hasOpenRequest(store, threadId) ? "waiting" : STATUS_AFTER[ended];
}

/**
 * Stores a request and shows the thread as waiting, in the list again if it was put away: whoever
 * asks waits until the owner answers. Without a turn it joins the thread's last run.
 */
export function openRequest(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  request: RuntimeRequest,
): void {
  active?.openRequests.add(request.id);
  const now = ctx.clock();
  ctx.unitOfWork.run((tx) => {
    const thread = tx.getThread(ctx.threadId);
    const runId = active?.runId ?? thread?.lastRunId ?? null;
    if (thread === null || runId === null) return;
    const state: RequestState = {
      threadId: ctx.threadId,
      runId,
      request,
      status: "open",
      decision: null,
      resolvedAt: null,
    };
    tx.putRequest(state);
    emitThreadEvent(tx, thread.id, { type: "request.upserted", request: state });

    const run = active === null ? null : tx.getRun(runId);
    if (run !== null && run.status !== "waiting") {
      const waitingRun: Run = { ...run, status: "waiting" };
      tx.putRun(waitingRun);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run: waitingRun });
    }
    const isHidden = thread.archived || needsWake(thread);
    if (thread.status === "waiting" && !isHidden) return;
    const waiting: Thread = { ...thread, status: "waiting", archived: false, updatedAt: now };
    putThread(tx, isHidden ? awakeThread(waiting, now) : waiting);
  });
}

export function resolveRequest(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  requestId: string,
  outcome: "answered" | "cancelled" | "expired",
): void {
  active?.openRequests.delete(requestId);
  const now = ctx.clock();
  ctx.unitOfWork.run((tx) => storeOutcome(ctx, tx, active, { requestId, outcome, now }));
}

function storeOutcome(
  ctx: TurnEventContext,
  tx: StoreWriter,
  active: ActiveTurn | null,
  {
    requestId,
    outcome,
    now,
  }: { requestId: string; outcome: "answered" | "cancelled" | "expired"; now: string },
): void {
  const thread = tx.getThread(ctx.threadId);
  if (thread === null) return;
  const existing = tx.getRequest(ctx.threadId, requestId);
  if (existing !== null) {
    const resolved: RequestState = {
      ...existing,
      status: existing.status === "answered" && outcome === "answered" ? "answered" : outcome,
      resolvedAt: existing.resolvedAt ?? now,
    };
    tx.putRequest(resolved);
    emitThreadEvent(tx, thread.id, { type: "request.upserted", request: resolved });
  }

  if (active === null) {
    stopWaiting(ctx.store, tx, thread, now);
  } else if (!active.settled && active.openRequests.size === 0) {
    const run = tx.getRun(active.runId);
    if (run !== null && run.status === "waiting") {
      const resumedRun: Run = { ...run, status: "running" };
      tx.putRun(resumedRun);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run: resumedRun });
    }
    if (thread.status === "waiting") {
      putThread(tx, { ...thread, status: "running", updatedAt: now });
    }
  }
}

/** The session that asked these has ended, so nobody can take an answer any more. */
export function dropRequests(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  requestIds: ReadonlySet<string>,
): void {
  const now = ctx.clock();
  for (const requestId of requestIds) {
    active?.openRequests.delete(requestId);
    ctx.unitOfWork.run((tx) => {
      if (tx.getRequest(ctx.threadId, requestId)?.status !== "open") return;
      storeOutcome(ctx, tx, active, { requestId, outcome: "cancelled", now });
    });
  }
}

/** With no turn at work a thread waits only for the questions of its background agents. */
function stopWaiting(store: StoreReader, tx: StoreWriter, thread: Thread, now: string): void {
  if (thread.status !== "waiting" || hasOpenRequest(store, thread.id)) return;
  const run = thread.lastRunId === null ? null : tx.getRun(thread.lastRunId);
  if (run === null) return;
  // A run that has not ended is still being prepared: its session does not have the message yet.
  const status = hasEnded(run.status) ? STATUS_AFTER[run.status] : "starting";
  putThread(tx, { ...thread, status, updatedAt: now });
}

/**
 * Has to be asked of the store: a transaction throws on a request this build cannot read, and the
 * store leaves it out. It sees what the transaction has written so far.
 */
function hasOpenRequest(store: Pick<StoreReader, "listRequests">, threadId: string): boolean {
  return store.listRequests(threadId, { status: "open" }).length > 0;
}

function hasEnded(status: RunStatus): status is EndedRunStatus {
  return status in STATUS_AFTER;
}

function putThread(tx: StoreWriter, thread: Thread): void {
  tx.putThread(thread);
  emitThreadUpsert(tx, thread);
}
