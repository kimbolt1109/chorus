export interface SchedulerOptions {
  /** Pause between streamed pieces; 0 makes every wait instant (tests). */
  stepDelayMs: number;
  /** Multiplier applied to every wait: 1 for replay-fast, 4 for replay-slow. */
  speedFactor: number;
}

export interface Scheduler {
  /** One streaming tick, `stepDelayMs` scaled by the model speed. */
  tick(signal: AbortSignal): Promise<void>;
  /** A scripted `delay` step, `ms` scaled by the model speed. */
  delay(ms: number, signal: AbortSignal): Promise<void>;
}

/** Every simulated pause goes through this one scheduler so tests can make them all instant. */
export function createScheduler(options: SchedulerOptions): Scheduler {
  const instant = options.stepDelayMs === 0;
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    sleep(instant ? 0 : Math.round(ms * options.speedFactor), signal);
  return {
    tick: (signal) => wait(options.stepDelayMs, signal),
    delay: (ms, signal) => wait(ms, signal),
  };
}

/** Resolves after `ms`, or as soon as `signal` aborts, whichever comes first. Never rejects. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}
