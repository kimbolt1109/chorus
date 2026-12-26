import type { AdapterEvent, Failure, Preferences, TurnItem } from "@chorus/core";

export interface TurnIdleLimits {
  /** Silence after which a turn is taken for hung; 0 never does. */
  idleMs: number;
  /** The same while a command, tool or agent runs. */
  commandMs: number;
}

const MINUTE_MS = 60_000;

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
 * stops it, and it is longer while something that can be silent for long is running.
 */
export class TurnIdleGuard {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly openRequests = new Set<string>();
  private readonly runningItems = new Set<string>();
  private backgroundAgents = 0;
  private stopped = false;

  constructor(
    private readonly limits: () => TurnIdleLimits,
    private readonly onStall: (silentMs: number) => void,
  ) {
    this.restart();
  }

  observe(event: AdapterEvent): void {
    if (event.type === "request.opened") this.openRequests.add(event.request.id);
    else if (event.type === "request.resolved") this.openRequests.delete(event.requestId);
    else if (event.type === "item.updated") this.track(event.item);
    else if (event.type === "background.updated") {
      this.backgroundAgents = event.agentCount ?? event.pendingCount;
    }
    this.restart();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private track(item: TurnItem): void {
    if (item.type !== "command" && item.type !== "tool_call" && item.type !== "subagent") return;
    if (item.status === "running" || item.status === "pending") this.runningItems.add(item.id);
    else this.runningItems.delete(item.id);
  }

  private restart(): void {
    clearTimeout(this.timer);
    if (this.stopped || this.openRequests.size > 0) return;
    const { idleMs, commandMs } = this.limits();
    const busy = this.runningItems.size > 0 || this.backgroundAgents > 0;
    const limit = busy ? commandMs : idleMs;
    if (limit <= 0) return;
    this.timer = setTimeout(() => {
      this.stop();
      this.onStall(limit);
    }, limit);
    this.timer.unref?.();
  }
}
