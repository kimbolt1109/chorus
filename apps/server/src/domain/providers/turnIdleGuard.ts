import type { AdapterEvent, Failure, Preferences, TurnItem } from "@chorus/core";

export interface TurnIdleLimits {
  /** Silence after which a turn is taken for hung; 0 never does. */
  idleMs: number;
  /** The same while a command, tool or agent runs. */
  commandMs: number;
}

const MINUTE_MS = 60_000;
/** How long signs of life alone may keep a turn going, because some CLIs try again for ever. */
const SIGNS_ALONE_MS = 60 * MINUTE_MS;

export function turnIdleLimits(
  preferences: Pick<Preferences, "turnIdleMinutes" | "commandIdleMinutes">,
): TurnIdleLimits {
  return {
    idleMs: preferences.turnIdleMinutes * MINUTE_MS,
    commandMs: preferences.commandIdleMinutes * MINUTE_MS,
  };
}

export function idleFailure(silentMs: number): Failure {
  const minutes = Math.max(1, Math.round(silentMs / MINUTE_MS));
  return {
    class: "provider_error",
    code: "turn_idle_timeout",
    message: `The agent sent nothing for ${minutes} minutes, so the turn was stopped.`,
    retryable: true,
  };
}

/**
 * Watches one turn of any provider. Every event starts the wait again, an open approval or question
 * stops it, and it is longer while something that can be silent for long is running. A mere sign of
 * life starts it again too, but not past an hour after the last real event.
 */
export class TurnIdleGuard {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly openRequests = new Set<string>();
  private readonly runningItems = new Set<string>();
  private backgroundAgents = 0;
  private stopped = false;
  private lastEventMs = performance.now();
  private longestMs = 0;

  constructor(
    private readonly limits: () => TurnIdleLimits,
    private readonly onStall: (silentMs: number) => void,
  ) {
    this.restart();
  }

  /** The longest the turn went without a real event, leaving out the time it waited for the owner. */
  get longestSilenceMs(): number {
    return Math.round(this.longestMs);
  }

  observe(event: AdapterEvent): void {
    if (event.type !== "alive") this.noteSilence();
    if (event.type === "request.opened") this.openRequests.add(event.request.id);
    else if (event.type === "request.resolved") this.openRequests.delete(event.requestId);
    else if (event.type === "item.updated") this.track(event.item);
    else if (event.type === "background.updated") {
      this.backgroundAgents = event.agentCount ?? event.pendingCount;
    }
    this.restart();
  }

  stop(): void {
    this.noteSilence();
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private track(item: TurnItem): void {
    if (item.type !== "command" && item.type !== "tool_call" && item.type !== "subagent") return;
    if (item.status === "running" || item.status === "pending") this.runningItems.add(item.id);
    else this.runningItems.delete(item.id);
  }

  private noteSilence(): void {
    if (this.stopped) return;
    const now = performance.now();
    if (this.openRequests.size === 0) {
      this.longestMs = Math.max(this.longestMs, now - this.lastEventMs);
    }
    this.lastEventMs = now;
  }

  private restart(): void {
    clearTimeout(this.timer);
    if (this.stopped || this.openRequests.size > 0) return;
    const { idleMs, commandMs } = this.limits();
    const busy = this.runningItems.size > 0 || this.backgroundAgents > 0;
    const limit = busy ? commandMs : idleMs;
    if (limit <= 0) return;
    const silentMs = performance.now() - this.lastEventMs;
    const waitMs = Math.min(limit, Math.max(limit, SIGNS_ALONE_MS) - silentMs);
    this.timer = setTimeout(() => {
      this.stop();
      this.onStall(silentMs + waitMs);
    }, waitMs);
    this.timer.unref?.();
  }
}
