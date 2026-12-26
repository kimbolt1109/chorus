import {
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type PermissionMode,
  type ProviderSession,
  type RequestState,
  type Run,
  type Thread,
  type TokenUsage,
  type TurnItem,
} from "@chorus/core";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TurnIdleGuard } from "@/domain/providers/turnIdleGuard.js";
import { outputKey, type LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import type { Logger } from "@/lib/logger.js";

import type { ParagraphBuffer } from "./paragraphBuffer.js";
import { awakeThread, needsWake } from "./threadLifecycle.js";
import type { TeamTurnOptions, TeamTurnOutcome } from "./threadPorts.js";
import {
  cancelOpenRequests,
  emitThreadEvent,
  emitThreadUpsert,
  settleOpenItems,
} from "./threadRecovery.js";

export interface ActiveTurn {
  runId: string;
  model: ModelSelection;
  mode: PermissionMode;
  session: ProviderSession | null;
  teamOptions?: TeamTurnOptions;
  resolveTeam?: (outcome: TeamTurnOutcome) => void;
  openAbort: AbortController | null;
  cleanupAbort: (() => void) | null;
  started: boolean;
  settled: boolean;
  cancellingStartup: boolean;
  /** This turn's session was opened by resuming an earlier one, which the CLI may no longer have. */
  resumed?: boolean;
  /** Runs this turn again on a new session. */
  restart?: () => void;
  /**
   * Items with an open live stream. The value is the text last copied there from the item itself,
   * or null once the stream is fed by the adapter's own output deltas.
   */
  liveItems: Map<string, string | null>;
  openRequests: Set<string>;
  assistantOrder: string[];
  assistantText: Map<string, string>;
  lastTokens: TokenUsage | null;
  /** Fails the turn when its CLI goes quiet. */
  idleGuard?: TurnIdleGuard;
  /** Agents ran during the turn, so its result may not be the last word. */
  sawAgents?: boolean;
  /** A team turn whose result came but that waits for its agents. */
  held?: boolean;
  acceptTimer?: ReturnType<typeof setTimeout>;
  /** What the turn said and used before the CLI went on by itself. */
  earlierReplies: string[];
  earlierTokens: TokenUsage | null;
  /** Resolves once the turn has settled. */
  done: Promise<void>;
  markDone: () => void;
}

export interface TurnEventContext {
  threadId: string;
  sessionProfileId: string;
  store: Store;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  paragraphBuffer: ParagraphBuffer;
  clock: () => string;
  logger: Logger;
  getQueuedCount: () => number;
  /** Told whenever the provider session id of this thread becomes known. */
  providerSessions?: ProviderSessionLedgerPort;
}

export interface TerminalSignal {
  status: "completed" | "interrupted" | "failed";
  failure: Failure | null;
  tokens: TokenUsage | null;
  sessionReusable: boolean;
}

export function createActiveTurn(
  runId: string,
  model: ModelSelection,
  mode: PermissionMode,
  teamOptions?: TeamTurnOptions,
  resolveTeam?: (outcome: TeamTurnOutcome) => void,
): ActiveTurn {
  let markDone = (): void => {};
  const done = new Promise<void>((resolve) => {
    markDone = resolve;
  });
  return {
    runId,
    model,
    mode,
    session: null,
    ...(teamOptions === undefined ? {} : { teamOptions }),
    ...(resolveTeam === undefined ? {} : { resolveTeam }),
    openAbort: new AbortController(),
    cleanupAbort: null,
    started: false,
    settled: false,
    cancellingStartup: false,
    liveItems: new Map(),
    openRequests: new Set(),
    assistantOrder: [],
    assistantText: new Map(),
    lastTokens: null,
    earlierReplies: [],
    earlierTokens: null,
    done,
    markDone,
  };
}

/** Sets aside a result the turn goes on past, so the outcome keeps both parts. */
export function keepReplySoFar(active: ActiveTurn, tokens: TokenUsage | null): void {
  active.earlierReplies.push(extractFinalText(active));
  active.assistantOrder = [];
  active.assistantText.clear();
  active.earlierTokens = sumTokens(active.earlierTokens, tokens ?? active.lastTokens);
  active.lastTokens = null;
}

/** Applies one AdapterEvent to projections, buffers, and live output; returns TerminalSignal on turn.terminal. */
export function applyAdapterEvent(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  event: AdapterEvent,
): TerminalSignal | null {
  switch (event.type) {
    case "session.updated":
      handleSessionUpdated(ctx, active, event);
      return null;

    case "quota.updated":
      ctx.providers.recordLiveQuota(ctx.sessionProfileId, event.usage);
      return null;

    case "background.updated":
      ctx.logger.debug("thread background work updated", {
        threadId: ctx.threadId,
        pendingCount: event.pendingCount,
      });
      return null;

    case "turn.started":
      if (active !== null && !active.settled) {
        markThreadRunning(ctx);
      }
      return null;

    case "item.updated":
      if (active !== null && !active.settled) {
        handleItemUpdated(ctx, active, event.item);
      }
      return null;

    case "output.delta":
      if (active !== null && !active.settled) {
        active.liveItems.set(event.itemId, null);
        ctx.liveOutput.append(outputKey(ctx.threadId, event.itemId), event.text);
      }
      return null;

    case "request.opened":
      if (active !== null && !active.settled) {
        handleRequestOpened(ctx, active, event.request);
      }
      return null;

    case "request.resolved":
      handleRequestResolved(ctx, active, event.requestId, event.outcome);
      return null;

    case "tokens.updated":
      handleTokensUpdated(ctx, active, event.tokens);
      return null;

    case "turn.terminal":
      return {
        status: event.status,
        failure: event.failure ?? null,
        tokens: event.tokens ?? null,
        sessionReusable: event.sessionReusable,
      };
  }
}

export function persistFlushedItem(
  unitOfWork: UnitOfWork,
  threadId: string,
  runId: string,
  item: TurnItem,
): void {
  unitOfWork.run((tx) => {
    if (tx.getThread(threadId) === null || tx.getRun(runId) === null) return;
    tx.putItem(threadId, runId, item);
    emitThreadEvent(tx, threadId, { type: "item.upserted", runId, item });
  });
}

/** Idempotently settles an active turn into its terminal state and notifies any team waiter. */
export function settleActiveTurn(
  ctx: TurnEventContext,
  active: ActiveTurn,
  outcome: {
    status: "completed" | "interrupted" | "failed";
    failure: Failure | null;
    tokens: TokenUsage | null;
    skipPersist?: boolean;
  },
): void {
  if (active.settled) return;
  active.settled = true;
  active.openAbort = null;
  active.cleanupAbort?.();
  active.cleanupAbort = null;
  active.idleGuard?.stop();
  clearTimeout(active.acceptTimer);
  ctx.providers.noteTurnSettled(ctx.sessionProfileId);

  if (outcome.skipPersist === true) {
    ctx.paragraphBuffer.clear();
  } else {
    ctx.paragraphBuffer.flushAll();
  }

  for (const itemId of active.liveItems.keys()) {
    ctx.liveOutput.close(outputKey(ctx.threadId, itemId));
  }
  active.liveItems.clear();
  active.openRequests.clear();

  const resolvedTokens = sumTokens(active.earlierTokens, outcome.tokens ?? active.lastTokens);
  const failure =
    outcome.status === "failed"
      ? (outcome.failure ?? {
          class: "provider_error",
          message: "Turn failed without error details",
          retryable: false,
        })
      : outcome.failure;

  if (outcome.skipPersist !== true) {
    const now = ctx.clock();
    ctx.unitOfWork.run((tx) => {
      const thread = tx.getThread(ctx.threadId);
      const run = tx.getRun(active.runId);
      if (thread === null) return;

      cancelOpenRequests(tx, thread.id, now, active.runId);
      if (outcome.status !== "completed" && run !== null) {
        settleOpenItems(tx, thread.id, run.id, outcome.status);
      }

      if (run !== null) {
        const settledRun: Run = {
          ...run,
          status: outcome.status,
          failure,
          tokens: resolvedTokens ?? run.tokens,
          endedAt: now,
        };
        tx.putRun(settledRun);
        emitThreadEvent(tx, thread.id, { type: "run.upserted", run: settledRun });
      }

      const nextStatus: Thread["status"] =
        outcome.status === "completed"
          ? "idle"
          : outcome.status === "interrupted"
            ? "stopped"
            : "error";
      // A failed turn wakes the thread, exactly like an approval or question waiting for input.
      const woken =
        outcome.status === "failed" && needsWake(thread) ? awakeThread(thread, now) : thread;
      const settledThread: Thread = {
        ...woken,
        status: nextStatus,
        lastError: outcome.status === "failed" ? failure : null,
        tokens: resolvedTokens ?? thread.tokens,
        queuedCount: ctx.getQueuedCount(),
        updatedAt: now,
      };
      tx.putThread(settledThread);
      emitThreadUpsert(tx, settledThread);

      if (resolvedTokens !== null) {
        tx.putUsageRecord({
          id: active.runId,
          recordedAt: now,
          profileId: thread.profileId,
          providerKind: ctx.providers.getEntry(thread.profileId)?.profile.kind ?? "unknown",
          model: active.model.model,
          threadId: thread.id,
          runId: active.runId,
          inputTokens: resolvedTokens.inputTokens,
          outputTokens: resolvedTokens.outputTokens,
          cachedInputTokens: resolvedTokens.cachedInputTokens ?? 0,
        });
      }
    });
  }

  active.markDone();
  active.resolveTeam?.({
    runId: active.runId,
    status: outcome.status,
    finalText: [...active.earlierReplies, extractFinalText(active)].filter(Boolean).join("\n\n"),
    failure,
    tokens: resolvedTokens,
  });
}

/** Hands a session id to the usage ledger; a ledger fault must never fail a turn. */
export function noteProviderSession(ctx: TurnEventContext, nativeSessionId: string): void {
  if (ctx.providerSessions === undefined) return;
  const profile = ctx.providers.getEntry(ctx.sessionProfileId)?.profile;
  if (profile === undefined) return;
  try {
    ctx.providerSessions.note({ threadId: ctx.threadId, nativeSessionId, profile });
  } catch (error) {
    ctx.logger.warn("could not record the provider session", { threadId: ctx.threadId, error });
  }
}

function handleSessionUpdated(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  event: Extract<AdapterEvent, { type: "session.updated" }>,
): void {
  if (event.nativeSessionId !== undefined) noteProviderSession(ctx, event.nativeSessionId);
  const shouldMarkRunning = active !== null && !active.settled && event.status === "running";
  if (event.nativeSessionId === undefined && !shouldMarkRunning) return;

  ctx.unitOfWork.run((tx) => {
    const thread = tx.getThread(ctx.threadId);
    if (thread === null) return;
    const nextNativeId = event.nativeSessionId ?? thread.nativeSessionId;
    const nextStatus =
      shouldMarkRunning && thread.status === "starting" ? "running" : thread.status;
    if (nextNativeId === thread.nativeSessionId && nextStatus === thread.status) return;

    const updated: Thread = {
      ...thread,
      nativeSessionId: nextNativeId,
      status: nextStatus,
      updatedAt: ctx.clock(),
    };
    persistThreadUpdate(tx, updated);
  });
}

function markThreadRunning(ctx: TurnEventContext): void {
  ctx.unitOfWork.run((tx) => {
    const thread = tx.getThread(ctx.threadId);
    if (thread === null || thread.status !== "starting") return;
    const updated: Thread = { ...thread, status: "running", updatedAt: ctx.clock() };
    persistThreadUpdate(tx, updated);
  });
}

function handleItemUpdated(ctx: TurnEventContext, active: ActiveTurn, item: TurnItem): void {
  if (item.type === "assistant_message" && item.parentItemId === undefined) {
    if (!active.assistantText.has(item.id)) {
      active.assistantOrder.push(item.id);
    }
    active.assistantText.set(item.id, item.text);
  }

  if (item.type === "command" || item.type === "reasoning") followLive(ctx, active, item);

  ctx.paragraphBuffer.push(active.runId, item);
}

/**
 * Keeps the live stream of a command or reasoning block: the store saves only some of its
 * snapshots, so this is where a reader sees it grow. Closed as soon as the item settles.
 */
function followLive(
  ctx: TurnEventContext,
  active: ActiveTurn,
  item: Extract<TurnItem, { type: "command" | "reasoning" }>,
): void {
  const key = outputKey(ctx.threadId, item.id);
  const copied = active.liveItems.get(item.id);
  const streaming = item.type === "command" || item.streaming;
  if (!streaming || isTerminalItemStatus(item.status)) {
    if (active.liveItems.delete(item.id)) ctx.liveOutput.close(key);
    return;
  }
  if (item.status !== "running" || copied === null) return;

  const text = item.type === "reasoning" ? item.text : (item.outputPreview ?? "");
  if (copied === text) return;
  if (copied !== undefined && text.startsWith(copied)) {
    ctx.liveOutput.append(key, text.slice(copied.length));
  } else {
    ctx.liveOutput.replace(key, text);
  }
  active.liveItems.set(item.id, text);
}

function handleRequestOpened(
  ctx: TurnEventContext,
  active: ActiveTurn,
  request: Extract<AdapterEvent, { type: "request.opened" }>["request"],
): void {
  active.openRequests.add(request.id);
  const now = ctx.clock();
  const state: RequestState = {
    threadId: ctx.threadId,
    runId: active.runId,
    request,
    status: "open",
    decision: null,
    resolvedAt: null,
  };
  ctx.unitOfWork.run((tx) => {
    const thread = tx.getThread(ctx.threadId);
    const run = tx.getRun(active.runId);
    if (thread === null) return;
    tx.putRequest(state);
    emitThreadEvent(tx, thread.id, { type: "request.upserted", request: state });

    if (run !== null && run.status !== "waiting") {
      const waitingRun: Run = { ...run, status: "waiting" };
      tx.putRun(waitingRun);
      emitThreadEvent(tx, thread.id, { type: "run.upserted", run: waitingRun });
    }
    if (thread.status !== "waiting") {
      const waiting: Thread = { ...thread, status: "waiting", updatedAt: now };
      persistThreadUpdate(tx, needsWake(thread) ? awakeThread(waiting, now) : waiting);
    } else if (needsWake(thread)) {
      persistThreadUpdate(tx, awakeThread(thread, now));
    }
  });
}

function handleRequestResolved(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  requestId: string,
  outcome: "answered" | "cancelled" | "expired",
): void {
  active?.openRequests.delete(requestId);
  const now = ctx.clock();
  ctx.unitOfWork.run((tx) => {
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

    if (active !== null && !active.settled && active.openRequests.size === 0) {
      const run = tx.getRun(active.runId);
      if (run !== null && run.status === "waiting") {
        const resumedRun: Run = { ...run, status: "running" };
        tx.putRun(resumedRun);
        emitThreadEvent(tx, thread.id, { type: "run.upserted", run: resumedRun });
      }
      if (thread.status === "waiting") {
        persistThreadUpdate(tx, { ...thread, status: "running", updatedAt: now });
      }
    }
  });
}

function handleTokensUpdated(
  ctx: TurnEventContext,
  active: ActiveTurn | null,
  tokens: TokenUsage,
): void {
  if (active !== null) active.lastTokens = tokens;
  const now = ctx.clock();
  ctx.unitOfWork.run((tx) => {
    const thread = tx.getThread(ctx.threadId);
    if (thread === null) return;
    if (active !== null && !active.settled) {
      const run = tx.getRun(active.runId);
      if (run !== null) {
        const updatedRun: Run = { ...run, tokens };
        tx.putRun(updatedRun);
        emitThreadEvent(tx, thread.id, { type: "run.upserted", run: updatedRun });
      }
    }
    persistThreadUpdate(tx, { ...thread, tokens, updatedAt: now });
  });
}

function persistThreadUpdate(tx: StoreWriter, thread: Thread): void {
  tx.putThread(thread);
  emitThreadUpsert(tx, thread);
}

/** Adds up two parts of a turn; how full the context is stays as the later part reported it. */
function sumTokens(earlier: TokenUsage | null, latest: TokenUsage | null): TokenUsage | null {
  if (earlier === null || latest === null) return latest ?? earlier;
  return {
    ...latest,
    inputTokens: earlier.inputTokens + latest.inputTokens,
    outputTokens: earlier.outputTokens + latest.outputTokens,
    cachedInputTokens: (earlier.cachedInputTokens ?? 0) + (latest.cachedInputTokens ?? 0),
  };
}

function isTerminalItemStatus(status: TurnItem["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "declined" ||
    status === "interrupted"
  );
}

function extractFinalText(active: ActiveTurn): string {
  for (let i = active.assistantOrder.length - 1; i >= 0; i -= 1) {
    const id = active.assistantOrder[i];
    if (id === undefined) continue;
    const text = active.assistantText.get(id) ?? "";
    if (text !== "") return text;
  }
  const lastId = active.assistantOrder.at(-1);
  return lastId === undefined ? "" : (active.assistantText.get(lastId) ?? "");
}
