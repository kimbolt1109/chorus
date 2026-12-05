export interface AcpTimeouts {
  /** initialize and session/new | resume | load | fork. */
  startupMs: number;
  /** Every other request, and the short commands (version, models, quota). */
  requestMs: number;
  /** A turn with no update for this long and nothing open is declared hung. */
  idleMs: number;
  /** Same, while a command is running. */
  commandMs: number;
  /** After session/cancel the agent has this long to answer the prompt. */
  cancelGraceMs: number;
  /** How long close() lets the process exit by itself before killing it. */
  closeGraceMs: number;
}

export const DEFAULT_TIMEOUTS: AcpTimeouts = {
  startupMs: 90_000,
  requestMs: 30_000,
  idleMs: 15 * 60_000,
  commandMs: 30 * 60_000,
  cancelGraceMs: 15_000,
  closeGraceMs: 3_000,
};
