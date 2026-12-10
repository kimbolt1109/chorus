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
  const room = Math.floor(
    Math.max(0, input.freeBytes - MEMORY_RESERVE_BYTES) / AGENT_MEMORY_BYTES,
  );
  return Math.min(input.maxParallel, Math.max(1, input.openAgents + room));
}
