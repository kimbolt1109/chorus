export type TimerStatus = "scheduled" | "sent" | "partial" | "cancelled" | "failed";

export type AmPm = "AM" | "PM";

export interface ClockTimeInput {
  readonly hours: number;
  readonly minutes: number;
  readonly ampm: AmPm;
}

export interface ResolvedClockTime {
  readonly targetTimestamp: number;
  readonly formattedTime: string;
  readonly isTomorrow: boolean;
  readonly totalDurationMs: number;
}

export interface TimerDelivery {
  readonly terminalHandle: string;
  readonly status: "sent" | "failed";
  readonly error?: string;
}

export interface TimedMessage {
  readonly id: string;
  readonly targetTime: string;
  readonly targetTimestamp: number;
  readonly message: string;
  readonly terminalHandles: readonly string[];
  readonly status: TimerStatus;
  readonly createdAt: number;
  readonly isTomorrow: boolean;
  readonly totalDurationMs: number;
  readonly deliveries?: readonly TimerDelivery[];
  readonly deliveredAt?: number;
  readonly error?: string;
}

export interface TimedMessageSummary extends TimedMessage {
  readonly remainingMs: number;
  readonly remainingFormatted: string;
}

export interface MessageDispatcherPort {
  sendMessage(terminalHandle: string, message: string): Promise<void>;
}

export interface TerminalFocusPort {
  focusTerminal(terminalHandle: string): Promise<void>;
}

export interface CurrentShellPort {
  setCurrentShellPid(pid: number | undefined): void;
}

export interface TerminalInfo {
  readonly handle: string;
  readonly title: string;
  readonly worktreePath?: string;
  /** Short project name derived from the worktree or CWD folder (e.g. "Trim", "small"). */
  readonly project?: string;
  readonly branch?: string;
  readonly preview?: string;
  readonly agentIdentity?: string;
  readonly host?: string;
  readonly commandLine?: string;
  readonly connected?: boolean;
  readonly isCurrent?: boolean;
  readonly isFocused?: boolean;
  /** Where the terminal comes from: Orca's terminal list or a system console. */
  readonly source?: "orca" | "universal";
}

export interface TerminalListerPort {
  listTerminals(): Promise<readonly TerminalInfo[]>;
}

/**
 * Persistence port for timers that are still waiting to fire.
 *
 * A scheduled message is a promise to the user: it must survive a backend
 * restart. The store only ever holds *pending* timers — finished history is
 * session-scoped and is not persisted.
 */
export interface TimerStorePort {
  load(): Promise<readonly TimedMessage[]>;
  save(timers: readonly TimedMessage[]): Promise<void>;
}

export interface CreateTimerInput {
  readonly hours: number;
  readonly minutes: number;
  readonly ampm: AmPm;
  readonly message: string;
  readonly terminalHandles: readonly string[];
  /** Optional relative delay in milliseconds (overrides clock resolution when provided). */
  readonly delayMs?: number;
}

export interface SendNowInput {
  readonly message: string;
  readonly terminalHandles: readonly string[];
}

export interface ClockTimerManagerOptions {
  /** Persists pending timers so they survive a backend restart. */
  readonly store?: TimerStorePort;
  /** Reports persistence failures without breaking timer scheduling. */
  readonly onError?: (error: unknown) => void;
  /**
   * Optional sleep/wake watchdog interval in milliseconds.
   * When set (e.g. 1000 in production), catches timers whose setTimeout drifted
   * across Windows sleep/hibernation and fires them promptly on wake.
   */
  readonly watchdogIntervalMs?: number;
  /** Optional clock override for deterministic tests. */
  readonly nowFn?: () => number;
}
