/** A live source of free memory, so the driver can start fewer agents when memory is short. */
export interface MemoryProbe {
  freeBytes(): number;
}

/**
 * One live agent's footprint: the largest full session measured at rest (Claude Code with the
 * owner's hooks, 691 MB) rounded up to the next 100 MB. See
 * `docs/research/agent-memory-2026-12-11.md`.
 */
export const AGENT_MEMORY_BYTES = 700 * 1024 * 1024;
/** Memory kept back for the app itself and everything else on the PC. */
export const MEMORY_RESERVE_BYTES = 1_500 * 1024 * 1024;

/**
 * How many agents may run at once: the configured parallel limit, reduced so that the agents
 * already open plus the ones starting now fit in the free memory beyond the reserve. Never
 * below one, so a run can always make progress.
 */
export function memoryParallelCap(input: {
  maxParallel: number;
  openAgents: number;
  freeBytes: number;
}): number {
  const room = Math.floor(Math.max(0, input.freeBytes - MEMORY_RESERVE_BYTES) / AGENT_MEMORY_BYTES);
  return Math.min(input.maxParallel, Math.max(1, input.openAgents + room));
}

/** Whether there is less free memory than what is kept back for everything but agents. */
export function isMemoryShort(memory: MemoryProbe): boolean {
  return memory.freeBytes() < MEMORY_RESERVE_BYTES;
}

/** A free-memory reading is taken again once it is this old, so a long run follows the PC. */
export const MEMORY_REREAD_MS = 30_000;

interface MemoryReading {
  freeBytes: number;
  openAgents: number;
  atMs: number;
}

/**
 * Free memory as the scheduler should see it. An agent dispatched a moment ago has not shown up
 * in the operating system's figure yet, so every agent dispatched since the last reading is
 * charged a full agent's worth against it. The reading is taken afresh when it is older than
 * `MEMORY_REREAD_MS` or when fewer agents are open than when it was taken.
 */
export class FreeMemoryTracker {
  private reading: MemoryReading | null = null;

  constructor(
    private readonly probe: MemoryProbe,
    private readonly now: () => number = Date.now,
  ) {}

  /** Makes the next call read again, however young the reading is. */
  forget(): void {
    this.reading = null;
  }

  /** Adds memory that came free to the reading, which goes on charging for agents still starting. */
  credit(bytes: number): void {
    if (this.reading !== null && bytes > 0) this.reading.freeBytes += bytes;
  }

  freeBytes(openAgents: number): number {
    const nowMs = this.now();
    const reading = this.reading;
    if (
      reading === null ||
      openAgents < reading.openAgents ||
      nowMs - reading.atMs >= MEMORY_REREAD_MS
    ) {
      const fresh = { freeBytes: this.probe.freeBytes(), openAgents, atMs: nowMs };
      this.reading = fresh;
      return fresh.freeBytes;
    }
    const dispatchedSince = openAgents - reading.openAgents;
    return Math.max(0, reading.freeBytes - dispatchedSince * AGENT_MEMORY_BYTES);
  }
}
