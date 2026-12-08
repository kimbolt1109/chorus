import { NotFoundError, ValidationError } from "@chorus/core";

import { formatClockTime, formatRemainingTime, resolveTargetTimestamp } from "./clockTime.js";
import type {
  ClockTimerManagerOptions,
  CreateTimerInput,
  MessageDispatcherPort,
  ResolvedClockTime,
  SendNowInput,
  TimedMessage,
  TimedMessageSummary,
  TimerDelivery,
  TimerStatus,
  TimerStorePort,
} from "./timerModel.js";

export class ClockTimerManager {
  private readonly timers = new Map<string, TimedMessage>();
  private readonly timeouts = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<string>();
  private readonly store: TimerStorePort | undefined;
  private readonly onError: (error: unknown) => void;
  private readonly nowFn: () => number;
  private readonly watchdog: ReturnType<typeof setInterval> | undefined;
  private idCounter = 0;

  constructor(
    private readonly dispatcher: MessageDispatcherPort,
    options: ClockTimerManagerOptions = {},
  ) {
    this.store = options.store;
    this.onError = options.onError ?? (() => undefined);
    this.nowFn = options.nowFn ?? (() => Date.now());

    if (options.watchdogIntervalMs !== undefined && options.watchdogIntervalMs > 0) {
      this.watchdog = setInterval(() => {
        this.sweepDueTimers();
      }, options.watchdogIntervalMs);
      this.watchdog.unref?.();
    }
  }

  createTimer(input: CreateTimerInput, now: Date = new Date(this.nowFn())): TimedMessage {
    if (input.terminalHandles.length === 0) {
      throw new ValidationError("at least one terminalHandle is required");
    }

    let resolved: ResolvedClockTime;
    if (input.delayMs !== undefined && input.delayMs > 0) {
      const targetTimestamp = now.getTime() + input.delayMs;
      const targetDate = new Date(targetTimestamp);
      const isTomorrow =
        targetDate.getFullYear() !== now.getFullYear() ||
        targetDate.getMonth() !== now.getMonth() ||
        targetDate.getDate() !== now.getDate();
      resolved = {
        targetTimestamp,
        formattedTime: formatClockTime(targetDate),
        isTomorrow,
        totalDurationMs: input.delayMs,
      };
    } else {
      resolved = resolveTargetTimestamp(
        {
          hours: input.hours,
          minutes: input.minutes,
          ampm: input.ampm,
        },
        now,
      );
    }

    this.idCounter += 1;
    const id = `timer_${this.nowFn()}_${this.idCounter}`;

    const timer: TimedMessage = {
      id,
      targetTime: resolved.formattedTime,
      targetTimestamp: resolved.targetTimestamp,
      message: input.message,
      terminalHandles: input.terminalHandles,
      status: "scheduled",
      createdAt: now.getTime(),
      isTomorrow: resolved.isTomorrow,
      totalDurationMs: resolved.totalDurationMs,
    };

    this.timers.set(id, timer);

    const delayMs = Math.max(0, resolved.targetTimestamp - now.getTime());
    const timeoutHandle = setTimeout(() => {
      void this.executeTimer(id);
    }, delayMs);

    this.timeouts.set(id, timeoutHandle);

    void this.persist();

    return timer;
  }

  /** Sends a message immediately to the targeted terminals and records the delivery result. */
  async sendNow(input: SendNowInput, now: Date = new Date(this.nowFn())): Promise<TimedMessage> {
    if (input.terminalHandles.length === 0) {
      throw new ValidationError("at least one terminalHandle is required");
    }

    this.idCounter += 1;
    const id = `timer_${this.nowFn()}_${this.idCounter}`;
    const deliveries = await this.dispatchAll(input.terminalHandles, input.message);
    const { status, deliveredAt, error } = summarizeDeliveries(deliveries, this.nowFn);

    const record: TimedMessage = {
      id,
      targetTime: formatClockTime(now),
      targetTimestamp: now.getTime(),
      message: input.message,
      terminalHandles: input.terminalHandles,
      status,
      createdAt: now.getTime(),
      isTomorrow: false,
      totalDurationMs: 0,
      deliveries,
      ...(deliveredAt !== undefined ? { deliveredAt } : {}),
      ...(error !== undefined ? { error } : {}),
    };

    this.timers.set(id, record);
    return record;
  }

  /** Retries failed terminal deliveries for a failed or partial timer. */
  async retryTimer(id: string): Promise<TimedMessage> {
    const existing = this.timers.get(id);
    if (!existing) {
      throw new NotFoundError("timer", id);
    }
    if (this.inFlight.has(id)) {
      throw new ValidationError(`timer ${id} is already being retried`);
    }
    if (existing.status !== "failed" && existing.status !== "partial") {
      throw new ValidationError(`timer ${id} cannot be retried in status "${existing.status}"`);
    }

    this.inFlight.add(id);
    try {
      const failedHandles =
        existing.deliveries && existing.deliveries.length > 0
          ? existing.deliveries.filter((d) => d.status === "failed").map((d) => d.terminalHandle)
          : [...existing.terminalHandles];

      const targets = failedHandles.length > 0 ? failedHandles : [...existing.terminalHandles];
      const retried = await this.dispatchAll(targets, existing.message);
      const retriedByHandle = new Map(retried.map((d) => [d.terminalHandle, d]));

      const mergedDeliveries: TimerDelivery[] = existing.terminalHandles.map((handle) => {
        const fresh = retriedByHandle.get(handle);
        if (fresh) return fresh;
        const prior = existing.deliveries?.find((d) => d.terminalHandle === handle);
        return prior ?? { terminalHandle: handle, status: "sent" };
      });

      const { status, deliveredAt, error } = summarizeDeliveries(mergedDeliveries, this.nowFn);
      const updated: TimedMessage = {
        ...existing,
        status,
        deliveries: mergedDeliveries,
        ...(deliveredAt !== undefined ? { deliveredAt } : {}),
        ...(error !== undefined ? { error } : { error: undefined }),
      };

      // Drop explicit undefined error key for clean JSON serialization.
      const cleaned: TimedMessage =
        updated.error === undefined
          ? {
              id: updated.id,
              targetTime: updated.targetTime,
              targetTimestamp: updated.targetTimestamp,
              message: updated.message,
              terminalHandles: updated.terminalHandles,
              status: updated.status,
              createdAt: updated.createdAt,
              isTomorrow: updated.isTomorrow,
              totalDurationMs: updated.totalDurationMs,
              ...(updated.deliveries ? { deliveries: updated.deliveries } : {}),
              ...(updated.deliveredAt !== undefined ? { deliveredAt: updated.deliveredAt } : {}),
            }
          : updated;

      this.timers.set(id, cleaned);
      return cleaned;
    } finally {
      this.inFlight.delete(id);
    }
  }

  /** Removes finished and cancelled timers from session history while keeping scheduled ones. */
  clearFinished(): number {
    let removed = 0;
    for (const [id, timer] of this.timers.entries()) {
      if (timer.status !== "scheduled") {
        this.timers.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Re-arms timers that were pending when the backend last stopped.
   *
   * A timer whose target time already passed while the backend was down is
   * delivered immediately — the promise to the user still holds.
   */
  async restore(now: Date = new Date()): Promise<number> {
    if (!this.store) {
      return 0;
    }

    const saved = await this.store.load();
    let restored = 0;

    for (const timer of saved) {
      if (timer.status !== "scheduled") {
        continue;
      }

      this.timers.set(timer.id, timer);
      this.idCounter += 1;
      restored += 1;

      const delayMs = timer.targetTimestamp - now.getTime();
      if (delayMs <= 0) {
        void this.executeTimer(timer.id);
        continue;
      }

      const timeoutHandle = setTimeout(() => {
        void this.executeTimer(timer.id);
      }, delayMs);
      this.timeouts.set(timer.id, timeoutHandle);
    }

    return restored;
  }

  /** Timers that are still waiting to fire. */
  pendingTimers(): readonly TimedMessage[] {
    return [...this.timers.values()].filter((timer) => timer.status === "scheduled");
  }

  private sweepDueTimers(): void {
    const currentMs = this.nowFn();
    for (const timer of this.timers.values()) {
      if (
        timer.status === "scheduled" &&
        !this.inFlight.has(timer.id) &&
        timer.targetTimestamp <= currentMs
      ) {
        void this.executeTimer(timer.id);
      }
    }
  }

  private async persist(): Promise<void> {
    if (!this.store) {
      return;
    }
    try {
      await this.store.save(this.pendingTimers());
    } catch (err) {
      this.onError(err);
    }
  }

  private async dispatchAll(
    handles: readonly string[],
    message: string,
  ): Promise<readonly TimerDelivery[]> {
    // Fan out to every targeted terminal; one dead terminal must not block the others.
    return Promise.all(
      handles.map(async (handle): Promise<TimerDelivery> => {
        try {
          await this.dispatcher.sendMessage(handle, message);
          return { terminalHandle: handle, status: "sent" };
        } catch (err) {
          return {
            terminalHandle: handle,
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
  }

  private async executeTimer(id: string): Promise<void> {
    const timer = this.timers.get(id);
    if (!timer || timer.status !== "scheduled" || this.inFlight.has(id)) {
      return;
    }

    this.inFlight.add(id);
    const existingTimeout = this.timeouts.get(id);
    if (existingTimeout !== undefined) {
      clearTimeout(existingTimeout);
      this.timeouts.delete(id);
    }

    try {
      const deliveries = await this.dispatchAll(timer.terminalHandles, timer.message);
      const { status, deliveredAt, error } = summarizeDeliveries(deliveries, this.nowFn);

      this.timers.set(id, {
        ...timer,
        status,
        deliveries,
        ...(deliveredAt !== undefined ? { deliveredAt } : {}),
        ...(error !== undefined ? { error } : {}),
      });
      void this.persist();
    } finally {
      this.inFlight.delete(id);
    }
  }

  cancelTimer(id: string): TimedMessage {
    const timer = this.timers.get(id);
    if (!timer) {
      throw new NotFoundError("timer", id);
    }

    if (this.inFlight.has(id)) {
      throw new ValidationError(`timer ${id} is currently delivering and cannot be cancelled`);
    }

    if (timer.status === "scheduled") {
      const handle = this.timeouts.get(id);
      if (handle !== undefined) {
        clearTimeout(handle);
        this.timeouts.delete(id);
      }

      const updated: TimedMessage = {
        ...timer,
        status: "cancelled",
      };
      this.timers.set(id, updated);
      void this.persist();
      return updated;
    }

    return timer;
  }

  getTimer(id: string, now: Date = new Date(this.nowFn())): TimedMessageSummary | undefined {
    const timer = this.timers.get(id);
    if (!timer) {
      return undefined;
    }
    return this.toSummary(timer, now);
  }

  listTimers(now: Date = new Date(this.nowFn())): readonly TimedMessageSummary[] {
    const list: TimedMessageSummary[] = [];
    for (const timer of this.timers.values()) {
      list.push(this.toSummary(timer, now));
    }
    // Scheduled first (soonest first), then finished most-recent first.
    return list.sort((a, b) => {
      if (a.status === "scheduled" && b.status !== "scheduled") return -1;
      if (a.status !== "scheduled" && b.status === "scheduled") return 1;
      if (a.status === "scheduled" && b.status === "scheduled") {
        return a.targetTimestamp - b.targetTimestamp;
      }
      return (b.deliveredAt ?? b.targetTimestamp) - (a.deliveredAt ?? a.targetTimestamp);
    });
  }

  private toSummary(timer: TimedMessage, now: Date): TimedMessageSummary {
    const remainingMs =
      timer.status === "scheduled" ? Math.max(0, timer.targetTimestamp - now.getTime()) : 0;

    return {
      ...timer,
      remainingMs,
      remainingFormatted: formatRemainingTime(remainingMs),
    };
  }

  dispose(): void {
    if (this.watchdog !== undefined) {
      clearInterval(this.watchdog);
    }
    for (const handle of this.timeouts.values()) {
      clearTimeout(handle);
    }
    this.timeouts.clear();
  }
}

function summarizeDeliveries(
  deliveries: readonly TimerDelivery[],
  nowFn: () => number = () => Date.now(),
): {
  readonly status: TimerStatus;
  readonly deliveredAt?: number;
  readonly error?: string;
} {
  const sentCount = deliveries.filter((d) => d.status === "sent").length;
  const failures = deliveries.filter((d) => d.status === "failed");
  const status: TimerStatus =
    sentCount === deliveries.length ? "sent" : sentCount > 0 ? "partial" : "failed";

  return {
    status,
    ...(sentCount > 0 ? { deliveredAt: nowFn() } : {}),
    ...(failures.length > 0
      ? {
          error: failures
            .map((f) => `${f.terminalHandle}: ${f.error ?? "unknown error"}`)
            .join("; "),
        }
      : {}),
  };
}
