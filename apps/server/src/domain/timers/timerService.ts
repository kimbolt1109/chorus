import {
  NotFoundError,
  ValidationError,
  type Timer,
  type TimerDraft,
  type TimerTarget,
} from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamServicePort } from "@/domain/teams/teamPorts.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { ClockTimerManager } from "./clockTimerManager.js";
import {
  TimerDeliveryRouter,
  mergeDeliveries,
  parseTargetHandle,
  summarizeDeliveries,
} from "./timerDelivery.js";
import type {
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalListerPort,
  TimedMessage,
  TimerStorePort,
} from "./timerModel.js";
import {
  SEND_NOW_TRIGGER,
  limitResetAt,
  orderTimers,
  resolveClockTrigger,
  toIso,
  toTimedMessage,
  toTimer,
} from "./timerRecords.js";
import type { TimerServicePort } from "./timerServicePort.js";
import { TimerTargets } from "./timerTargets.js";

export interface TimerServiceDeps {
  store: Pick<
    Store,
    "getTimer" | "listTimers" | "saveTimer" | "listProjects" | "listThreads" | "listTeamRuns"
  >;
  threads: Pick<ThreadServicePort, "send">;
  teams: Pick<TeamServicePort, "post">;
  terminals: Pick<TerminalServicePort, "input" | "listOpenTerminals">;
  /** The composite terminal adapter: Orca terminals and other Windows consoles. */
  consoles: MessageDispatcherPort & TerminalListerPort & TerminalFocusPort;
  providers: Pick<ProviderRegistryPort, "getEntry">;
  /** Epoch milliseconds; the engine and every stored time read the clock through this. */
  now?: () => number;
  newId?: () => string;
  /** How often the engine looks for timers that slept through a Windows sleep. */
  watchdogIntervalMs?: number;
  logger?: Logger;
}

const DEFAULT_WATCHDOG_INTERVAL_MS = 1_000;

/**
 * Timed messages (spec section 20). SQLite holds every timer and its history; the engine
 * (`ClockTimerManager`) only keeps the scheduled ones armed and fires them, with its clock rules
 * and its sleep watchdog unchanged.
 */
export class TimerService implements TimerServicePort {
  private readonly store: TimerServiceDeps["store"];
  private readonly providers: TimerServiceDeps["providers"];
  private readonly router: TimerDeliveryRouter;
  private readonly targetLister: TimerTargets;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly watchdogIntervalMs: number;
  private readonly logger: Logger;

  private manager: ClockTimerManager | null = null;
  /** Timers the engine holds right now, so one is never armed twice. */
  private readonly armed = new Set<string>();
  /** Timers waiting for the engine's next `restore`, which is how it takes in a timer to arm. */
  private armQueue: TimedMessage[] = [];
  private readonly retrying = new Set<string>();

  constructor(deps: TimerServiceDeps) {
    this.store = deps.store;
    this.providers = deps.providers;
    this.now = deps.now ?? (() => Date.now());
    this.newId = deps.newId ?? (() => `timer_${crypto.randomUUID()}`);
    this.watchdogIntervalMs = deps.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS;
    this.logger = deps.logger ?? getLogger("timers");
    this.router = new TimerDeliveryRouter({
      threads: deps.threads,
      teams: deps.teams,
      terminals: deps.terminals,
      consoles: deps.consoles,
    });
    this.targetLister = new TimerTargets({
      store: deps.store,
      terminals: deps.terminals,
      consoles: deps.consoles,
      logger: this.logger,
    });
  }

  list(): { timers: Timer[] } {
    return { timers: orderTimers(this.store.listTimers()) };
  }

  async create(draft: TimerDraft): Promise<Timer> {
    const targets = normalizeTargets(draft.targets);
    const nowMs = this.now();
    const fireAt = this.resolveFireAt(draft.trigger, nowMs);
    const timer: Timer = {
      id: this.newId(),
      message: draft.message,
      targets,
      trigger: draft.trigger,
      state: "scheduled",
      fireAt: fireAt === null ? null : toIso(fireAt),
      createdAt: toIso(nowMs),
      deliveredAt: null,
      deliveries: [],
      error: null,
    };
    this.store.saveTimer(timer);
    await this.arm([timer]);
    return timer;
  }

  async sendNow(params: Pick<TimerDraft, "message" | "targets">): Promise<Timer> {
    const targets = normalizeTargets(params.targets);
    const createdAt = toIso(this.now());
    const deliveries = await this.router.deliverEach(targets, params.message);
    const { state, error } = summarizeDeliveries(deliveries);
    const timer: Timer = {
      id: this.newId(),
      message: params.message,
      targets,
      trigger: SEND_NOW_TRIGGER,
      state,
      fireAt: createdAt,
      createdAt,
      deliveredAt: state === "failed" ? null : toIso(this.now()),
      deliveries,
      error,
    };
    this.store.saveTimer(timer);
    return timer;
  }

  async retry(params: { id: string }): Promise<Timer> {
    const stored = this.require(params.id);
    if (stored.state !== "failed" && stored.state !== "partial") {
      throw new ValidationError(`timer ${stored.id} cannot be retried in state "${stored.state}"`);
    }
    if (this.retrying.has(stored.id)) {
      throw new ValidationError(`timer ${stored.id} is already being retried`);
    }

    this.retrying.add(stored.id);
    try {
      const failed = stored.deliveries.filter((d) => d.status === "failed").map((d) => d.handle);
      const handles = failed.length > 0 ? failed : stored.targets;
      const fresh = await this.router.deliverEach(handles, stored.message);
      const deliveries = mergeDeliveries(stored.targets, stored.deliveries, fresh);
      const { state, error } = summarizeDeliveries(deliveries);
      const timer: Timer = {
        ...stored,
        state,
        deliveries,
        error,
        deliveredAt: fresh.some((d) => d.status === "sent")
          ? toIso(this.now())
          : stored.deliveredAt,
      };
      this.store.saveTimer(timer);
      return timer;
    } finally {
      this.retrying.delete(stored.id);
    }
  }

  /** Cancelling a timer that already finished changes nothing and returns it. */
  cancel(params: { id: string }): Timer {
    const stored = this.require(params.id);
    if (stored.state !== "scheduled") return stored;

    if (this.manager !== null && this.armed.has(stored.id)) {
      const cancelled = this.persistTimed(this.manager.cancelTimer(stored.id));
      this.armed.delete(stored.id);
      return cancelled;
    }
    const cancelled: Timer = { ...stored, state: "cancelled" };
    this.store.saveTimer(cancelled);
    return cancelled;
  }

  /** A timer that is delivering at this moment cannot be cancelled and is skipped. */
  cancelAll(): { cancelled: number } {
    let cancelled = 0;
    for (const timer of this.store.listTimers()) {
      if (timer.state !== "scheduled") continue;
      try {
        this.cancel({ id: timer.id });
        cancelled += 1;
      } catch (error) {
        this.logger.warn("timer was not cancelled", {
          timerId: timer.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { cancelled };
  }

  async targets(): Promise<{ targets: TimerTarget[] }> {
    return { targets: await this.targetLister.list() };
  }

  async focusTarget(params: { handle: string }): Promise<Record<string, never>> {
    await this.targetLister.focus(params.handle);
    return {};
  }

  async start(): Promise<void> {
    if (this.manager !== null) return;
    this.manager = this.buildManager();
    // A timer whose time passed while Uriel was closed is fired once, right now, by the engine.
    await this.arm(this.store.listTimers().filter((timer) => timer.state === "scheduled"));
    await this.refreshLimitResets();
  }

  stop(): void {
    this.manager?.dispose();
    this.manager = null;
    this.armed.clear();
    this.armQueue = [];
  }

  async refreshLimitResets(): Promise<number> {
    const nowMs = this.now();
    const resolved: Timer[] = [];
    for (const timer of this.store.listTimers()) {
      if (timer.state !== "scheduled" || timer.fireAt !== null) continue;
      if (timer.trigger.type !== "limit_reset") continue;
      const resetAt = limitResetAt(this.providers.getEntry(timer.trigger.profileId), nowMs);
      if (resetAt === null) continue;
      const updated: Timer = { ...timer, fireAt: toIso(resetAt) };
      this.store.saveTimer(updated);
      resolved.push(updated);
    }
    await this.arm(resolved);
    return resolved.length;
  }

  private resolveFireAt(trigger: TimerDraft["trigger"], nowMs: number): number | null {
    if (trigger.type !== "limit_reset") return resolveClockTrigger(trigger, nowMs);
    const entry = this.providers.getEntry(trigger.profileId);
    if (entry === null) throw new NotFoundError("provider profile", trigger.profileId);
    return limitResetAt(entry, nowMs);
  }

  private require(id: string): Timer {
    const timer = this.store.getTimer(id);
    if (timer === null) throw new NotFoundError("timer", id);
    return timer;
  }

  /**
   * Hands scheduled timers that have a fire time to the engine. The engine takes timers in through
   * `restore`, which also fires one whose time already passed.
   */
  private async arm(timers: readonly Timer[]): Promise<void> {
    const manager = this.manager;
    if (manager === null) return;
    const fresh = timers.filter(
      (timer) => timer.state === "scheduled" && timer.fireAt !== null && !this.armed.has(timer.id),
    );
    if (fresh.length === 0) return;
    for (const timer of fresh) {
      this.armed.add(timer.id);
      this.armQueue.push(toTimedMessage(timer));
    }
    await manager.restore(new Date(this.now()));
  }

  private buildManager(): ClockTimerManager {
    const feed: TimerStorePort = {
      load: async () => {
        const queued = this.armQueue;
        this.armQueue = [];
        return queued;
      },
      // The engine saves after a timer fires or is cancelled; the full record goes to SQLite.
      save: async () => {
        this.settleFinished(manager);
      },
    };
    const manager = new ClockTimerManager(this.router, {
      store: feed,
      onError: (error) => {
        this.logger.error("timer state could not be saved", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
      watchdogIntervalMs: this.watchdogIntervalMs,
      nowFn: this.now,
    });
    return manager;
  }

  /** Writes every timer the engine has finished to SQLite, then lets the engine forget them. */
  private settleFinished(manager: ClockTimerManager): void {
    for (const timed of manager.listTimers(new Date(this.now()))) {
      if (timed.status === "scheduled") continue;
      this.persistTimed(timed);
      this.armed.delete(timed.id);
    }
    manager.clearFinished();
  }

  private persistTimed(timed: TimedMessage): Timer {
    const timer = toTimer(timed, this.store.getTimer(timed.id));
    this.store.saveTimer(timer);
    return timer;
  }
}

/** Each handle must be well formed; a repeated handle is sent to once. */
function normalizeTargets(handles: readonly string[]): string[] {
  const unique = [...new Set(handles.map((handle) => handle.trim()))];
  for (const handle of unique) parseTargetHandle(handle);
  return unique;
}
