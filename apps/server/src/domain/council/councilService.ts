import { randomUUID } from "node:crypto";

import {
  applyCouncilEvent,
  ConflictError,
  COUNCIL_PAGE_SIZE,
  NotFoundError,
  ValidationError,
  type Council,
  type CouncilEvent,
  type CouncilSeatStatus,
  type CouncilStatus,
  type Group,
} from "@chorus/core";

import { getLogger, type Logger } from "@/lib/logger.js";

import type {
  CouncilEventSink,
  CouncilModelResolver,
  CouncilPage,
  CouncilListRequest,
  CouncilPageRequest,
  CouncilRunOptions,
  CouncilRunResult,
  CouncilServicePort,
  CouncilStore,
  CouncilTokenUsage,
  CouncilTurnRunner,
  CreateCouncilInput,
} from "./councilPorts.js";
import { askedQuestions, buildPreviousDecisionSummary } from "./councilHistory.js";
import { executeCouncilFormat } from "./councilRounds.js";
import { summarizeCouncil } from "./councilSummary.js";
import { describeError, resolveCouncilSeats, type MutableTokenUsage } from "./councilTurns.js";
import { recordingUsage } from "./councilUsage.js";

const TERMINAL_STATUSES: ReadonlySet<CouncilStatus> = new Set(["decided", "failed", "cancelled"]);
const SERVER_STOPPED = "The server stopped during this council";

export interface CouncilServiceDeps {
  readonly turnRunner: CouncilTurnRunner;
  readonly store?: CouncilStore;
  readonly eventSink?: CouncilEventSink;
  readonly modelResolver?: CouncilModelResolver;
  readonly clock?: () => string;
  readonly idGenerator?: () => string;
  readonly logger?: Logger;
}

/** Pure in-memory CouncilStore storing ordered events and reduced snapshots. */
export class InMemoryCouncilStore implements CouncilStore {
  private readonly snapshots = new Map<string, Council>();
  private readonly events = new Map<string, CouncilEvent[]>();

  appendEvent(councilId: string, event: CouncilEvent, nextState: Council): void {
    const list = this.events.get(councilId) ?? [];
    list.push(event);
    this.events.set(councilId, list);
    this.snapshots.set(councilId, nextState);
  }

  getCouncil(councilId: string): Council | null {
    return this.snapshots.get(councilId) ?? null;
  }

  listCouncils(projectId?: string | null): Council[] {
    const all = [...this.snapshots.values()];
    const filtered = projectId === undefined ? all : all.filter((c) => c.projectId === projectId);
    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listCouncilSummaries(page: CouncilPageRequest): CouncilPage {
    const all = this.listCouncils(page.projectId);
    const start =
      page.cursor === undefined ? 0 : all.findIndex((council) => council.id === page.cursor) + 1;
    const councils = all.slice(start, start + page.limit);
    const hasMore = start + councils.length < all.length;
    return {
      councils: councils.map(summarizeCouncil),
      nextCursor: hasMore ? (councils.at(-1)?.id ?? null) : null,
    };
  }

  listEvents(councilId: string): CouncilEvent[] {
    return [...(this.events.get(councilId) ?? [])];
  }
}

interface RoundLaunch extends Pick<CouncilRunOptions, "withoutWriteAccess"> {
  startRound: number;
  previousDecisionSummary: string | null;
  externalSignal?: AbortSignal;
  cleanupListener?: () => void;
}

interface ActiveExecution {
  readonly controller: AbortController;
  readonly usage: MutableTokenUsage;
  promise: Promise<CouncilRunResult>;
  cancelRequested: boolean;
}

/**
 * Orchestrates Uriel's 4 multi-agent council formats (quick_poll, council, debate, and Sakana Fugu)
 * over isolated read-only turns with anonymous peer cross-checks, repair retries, resilient
 * seat fallbacks, and event-sourced persistence via `@chorus/core`.
 */
export class CouncilService implements CouncilServicePort {
  private readonly store: CouncilStore;
  private readonly clock: () => string;
  private readonly idGenerator: () => string;
  private readonly logger: Logger;
  private readonly active = new Map<string, ActiveExecution>();
  private readonly listeners = new Map<
    string,
    Set<(event: CouncilEvent, state: Council) => void>
  >();

  constructor(private readonly deps: CouncilServiceDeps) {
    this.store = deps.store ?? new InMemoryCouncilStore();
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.idGenerator = deps.idGenerator ?? (() => randomUUID());
    this.logger = deps.logger ?? getLogger("council.service");
  }

  start(input: CreateCouncilInput, options: CouncilRunOptions = {}): Council {
    const question = input.question.trim();
    if (question === "") {
      throw new ValidationError("Council question must not be empty");
    }
    const format = input.format ?? "council";
    const maxVerificationRounds = input.maxVerificationRounds ?? 2;
    if (
      !Number.isInteger(maxVerificationRounds) ||
      maxVerificationRounds < 1 ||
      maxVerificationRounds > 4
    ) {
      throw new ValidationError("maxVerificationRounds must be an integer between 1 and 4");
    }

    const { groupId, seats } = resolveCouncilSeats(input, format, this.deps.modelResolver);
    const councilId = this.idGenerator();
    const now = this.clock();
    const trimmedContext = input.context?.trim() ?? "";

    const initial: Council = {
      id: councilId,
      projectId: input.projectId ?? null,
      groupId,
      question,
      context: trimmedContext === "" ? null : trimmedContext,
      format,
      status: format === "fugu" ? "decomposing" : "answering",
      round: 1,
      maxVerificationRounds,
      seats,
      plan: null,
      answers: [],
      critiques: [],
      verifications: [],
      decision: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };

    const unsubscribe =
      options.onEvent !== undefined ? this.subscribe(councilId, options.onEvent) : undefined;

    this.emit(councilId, { type: "council.created", council: initial });
    this.launchExecution(councilId, {
      startRound: 1,
      previousDecisionSummary: null,
      withoutWriteAccess: options.withoutWriteAccess,
      externalSignal: options.signal,
      cleanupListener: unsubscribe,
    });
    return this.requireCouncil(councilId);
  }

  async run(input: CreateCouncilInput, options: CouncilRunOptions = {}): Promise<CouncilRunResult> {
    const started = this.start(input, options);
    return this.waitFor(started.id);
  }

  async waitFor(councilId: string): Promise<CouncilRunResult> {
    const running = this.active.get(councilId);
    if (running !== undefined) return running.promise;
    const existing = this.get(councilId);
    if (existing === null) throw new NotFoundError("Council", councilId);
    return { council: existing, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
  }

  async followUp(
    councilId: string,
    question: string,
    options: CouncilRunOptions = {},
  ): Promise<Council> {
    const started = this.startFollowUp(councilId, question, options);
    return (await this.waitFor(started.id)).council;
  }

  startFollowUp(councilId: string, question: string, options: CouncilRunOptions = {}): Council {
    const trimmed = question.trim();
    if (trimmed === "") {
      throw new ValidationError("Follow-up question must not be empty");
    }
    const current = this.get(councilId);
    if (current === null) {
      throw new NotFoundError("Council", councilId);
    }
    if (this.active.has(councilId) || !TERMINAL_STATUSES.has(current.status)) {
      throw new ConflictError(`Council "${councilId}" is currently ${current.status}`);
    }
    if (current.decision === null) {
      throw new ConflictError(
        `Council "${councilId}" ended without a decision, so there is nothing to follow up on`,
      );
    }

    const nextRound = current.round + 1;
    const previousDecisionSummary = buildPreviousDecisionSummary(
      askedQuestions(this.store.listEvents(councilId)),
    );
    const unsubscribe =
      options.onEvent !== undefined ? this.subscribe(councilId, options.onEvent) : undefined;

    this.emit(councilId, {
      type: "council.followup.started",
      question: trimmed,
      round: nextRound,
      at: this.clock(),
    });
    for (const seat of current.seats) {
      this.emit(councilId, {
        type: "council.seat.updated",
        seatId: seat.seatId,
        status: "pending",
        absentReason: null,
        at: this.clock(),
      });
    }

    this.launchExecution(councilId, {
      startRound: nextRound,
      previousDecisionSummary,
      withoutWriteAccess: options.withoutWriteAccess,
      externalSignal: options.signal,
      cleanupListener: unsubscribe,
    });
    return this.requireCouncil(councilId);
  }

  async cancel(councilId: string): Promise<Council> {
    const current = this.get(councilId);
    if (current === null) {
      throw new NotFoundError("Council", councilId);
    }
    const running = this.active.get(councilId);
    if (running !== undefined) {
      running.cancelRequested = true;
      running.controller.abort();
      const result = await running.promise;
      return result.council;
    }
    if (TERMINAL_STATUSES.has(current.status)) {
      return current;
    }
    this.markSeatsAbsent(councilId, ["working"], "cancelled");
    this.emit(councilId, { type: "council.status", status: "cancelled", at: this.clock() });
    return this.requireCouncil(councilId);
  }

  get(councilId: string): Council | null {
    return this.store.getCouncil(councilId);
  }

  list(request: CouncilListRequest): CouncilPage {
    if (request.limit === undefined && request.cursor === undefined) {
      return { councils: this.store.listCouncils(request.projectId), nextCursor: null };
    }
    return this.store.listCouncilSummaries({
      ...request,
      limit: request.limit ?? COUNCIL_PAGE_SIZE,
    });
  }

  listEvents(councilId: string): CouncilEvent[] {
    return this.store.listEvents(councilId);
  }

  listGroups(): Group[] {
    return this.deps.modelResolver?.listGroups() ?? [];
  }

  subscribe(
    councilId: string,
    listener: (event: CouncilEvent, state: Council) => void,
  ): () => void {
    let set = this.listeners.get(councilId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(councilId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(councilId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(councilId);
    };
  }

  async shutdown(): Promise<void> {
    const ids = [...this.active.keys()];
    await Promise.all(ids.map((id) => this.cancel(id).catch(() => undefined)));
  }

  /** Ends the councils a stopped server left unfinished: nothing works on them any more. */
  recoverOnStartup(): void {
    for (const { id, status } of this.store.listCouncils()) {
      if (TERMINAL_STATUSES.has(status) || this.active.has(id)) continue;
      this.markSeatsAbsent(id, ["pending", "working"], SERVER_STOPPED);
      this.emit(id, {
        type: "council.status",
        status: "failed",
        error: SERVER_STOPPED,
        at: this.clock(),
      });
    }
  }

  private launchExecution(councilId: string, params: RoundLaunch): ActiveExecution {
    const controller = new AbortController();
    const usage: MutableTokenUsage = { inputTokens: 0, outputTokens: 0 };
    const exec: ActiveExecution = {
      controller,
      usage,
      promise: Promise.resolve({
        council: this.requireCouncil(councilId),
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      }),
      cancelRequested: false,
    };

    let onExternalAbort: (() => void) | undefined;
    if (params.externalSignal !== undefined) {
      if (params.externalSignal.aborted) {
        exec.cancelRequested = true;
        controller.abort();
      } else {
        onExternalAbort = () => {
          exec.cancelRequested = true;
          controller.abort();
        };
        params.externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    let settled = false;
    const runAsync = async (): Promise<CouncilRunResult> => {
      try {
        return await this.executeLifecycle(councilId, exec, params);
      } finally {
        settled = true;
        if (onExternalAbort !== undefined && params.externalSignal !== undefined) {
          params.externalSignal.removeEventListener("abort", onExternalAbort);
        }
        if (this.active.get(councilId) === exec) {
          this.active.delete(councilId);
        }
        params.cleanupListener?.();
      }
    };

    this.active.set(councilId, exec);
    exec.promise = runAsync();
    if (settled && this.active.get(councilId) === exec) {
      this.active.delete(councilId);
    }
    return exec;
  }

  private async executeLifecycle(
    councilId: string,
    exec: ActiveExecution,
    { startRound, previousDecisionSummary, withoutWriteAccess }: RoundLaunch,
  ): Promise<CouncilRunResult> {
    const isCancelled = (): boolean => exec.cancelRequested || exec.controller.signal.aborted;
    try {
      if (isCancelled()) return this.finalizeCancelled(councilId, exec);
      await executeCouncilFormat(
        {
          councilId,
          turnRunner: recordingUsage(this.turnRunnerFor(withoutWriteAccess === true), (spent) => {
            this.emit(councilId, {
              type: "council.usage.recorded",
              ...spent,
              at: this.clock(),
            });
          }),
          signal: exec.controller.signal,
          usage: exec.usage,
          isCancelled,
          clock: this.clock,
          emit: (event) => {
            this.emit(councilId, event);
          },
          getCouncil: () => this.requireCouncil(councilId),
        },
        startRound,
        previousDecisionSummary,
      );
      if (isCancelled()) return this.finalizeCancelled(councilId, exec);
      return { council: this.requireCouncil(councilId), usage: toTokenUsage(exec.usage) };
    } catch (error) {
      if (isCancelled()) return this.finalizeCancelled(councilId, exec);
      const reason = describeError(error);
      this.logger.error("council execution failed unexpectedly", { councilId, error });
      this.emit(councilId, {
        type: "council.status",
        status: "failed",
        error: reason,
        at: this.clock(),
      });
      return { council: this.requireCouncil(councilId), usage: toTokenUsage(exec.usage) };
    }
  }

  private turnRunnerFor(withoutWriteAccess: boolean): CouncilTurnRunner {
    const { turnRunner } = this.deps;
    if (!withoutWriteAccess) return turnRunner;
    return {
      canResume: (model) => turnRunner.canResume?.(model) === true,
      runTurn: (request) => turnRunner.runTurn({ ...request, withoutWriteAccess }),
    };
  }

  private finalizeCancelled(councilId: string, exec: ActiveExecution): CouncilRunResult {
    const current = this.get(councilId);
    if (current !== null && !TERMINAL_STATUSES.has(current.status)) {
      this.markSeatsAbsent(councilId, ["working"], "cancelled");
      this.emit(councilId, {
        type: "council.status",
        status: "cancelled",
        at: this.clock(),
      });
    }
    return { council: this.requireCouncil(councilId), usage: toTokenUsage(exec.usage) };
  }

  private markSeatsAbsent(
    councilId: string,
    statuses: readonly CouncilSeatStatus[],
    reason: string,
  ): void {
    const current = this.requireCouncil(councilId);
    const now = this.clock();
    for (const seat of current.seats) {
      if (statuses.includes(seat.status)) {
        this.emit(councilId, {
          type: "council.seat.updated",
          seatId: seat.seatId,
          status: "absent",
          absentReason: reason,
          at: now,
        });
      }
    }
  }

  private emit(councilId: string, event: CouncilEvent): Council {
    const previous = event.type === "council.created" ? null : this.store.getCouncil(councilId);
    const nextState = applyCouncilEvent(previous, event);
    if (nextState === null) {
      throw new NotFoundError("Council", councilId);
    }
    this.store.appendEvent(councilId, event, nextState);
    this.deps.eventSink?.emit(councilId, event, nextState);
    const set = this.listeners.get(councilId);
    if (set !== undefined) {
      for (const listener of [...set]) {
        try {
          listener(event, nextState);
        } catch (error) {
          this.logger.warn("council listener failed", { councilId, error });
        }
      }
    }
    return nextState;
  }

  private requireCouncil(councilId: string): Council {
    const council = this.store.getCouncil(councilId);
    if (council === null) throw new NotFoundError("Council", councilId);
    return council;
  }
}

function toTokenUsage(usage: MutableTokenUsage): CouncilTokenUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.inputTokens + usage.outputTokens,
  };
}
