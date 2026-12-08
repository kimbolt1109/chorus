import type { TimerRpc } from "@chorus/core";
import type { z } from "zod";

type TimerParams<M extends keyof typeof TimerRpc> = z.infer<(typeof TimerRpc)[M][0]>;
type TimerResult<M extends keyof typeof TimerRpc> = z.infer<(typeof TimerRpc)[M][1]>;

/**
 * The timer RPC methods as service methods: each takes the parsed params object of the RPC method
 * named after the dot and returns its result object. The shapes come from `TimerRpc` in
 * `@chorus/core`, so a contract change shows up here as a type error.
 */
export interface TimerServicePort {
  /** Scheduled timers first (soonest first), then history newest first. */
  list(params: TimerParams<"timers.list">): TimerResult<"timers.list">;
  create(params: TimerParams<"timers.create">): Promise<TimerResult<"timers.create">>;
  sendNow(params: TimerParams<"timers.sendNow">): Promise<TimerResult<"timers.sendNow">>;
  /** Sends again to the targets that failed; only a failed or partly sent timer can be retried. */
  retry(params: TimerParams<"timers.retry">): Promise<TimerResult<"timers.retry">>;
  cancel(params: TimerParams<"timers.cancel">): TimerResult<"timers.cancel">;
  cancelAll(params: TimerParams<"timers.cancelAll">): TimerResult<"timers.cancelAll">;
  targets(params: TimerParams<"timers.targets">): Promise<TimerResult<"timers.targets">>;
  focusTarget(
    params: TimerParams<"timers.focusTarget">,
  ): Promise<TimerResult<"timers.focusTarget">>;

  /** Reloads pending timers and arms them; a time that already passed fires once. */
  start(): Promise<void>;
  /** Disarms every timer and the watchdog. Pending timers stay stored for the next start. */
  stop(): void;
  /**
   * Looks up the reset time again for every `limit_reset` timer that has none yet, arms the ones
   * that now have one and returns how many that was. Call it whenever provider quota changes.
   */
  refreshLimitResets(): Promise<number>;
}
