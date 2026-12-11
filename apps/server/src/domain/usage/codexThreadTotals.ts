/** One Codex thread as Codex's own state database records it. */
export interface CodexThread {
  /** The thread id; a rollout file's session id is the same text. */
  id: string;
  /** When the thread began, in milliseconds since 1970. */
  createdAtMs: number;
  /** When the thread last changed, in milliseconds since 1970. */
  updatedAtMs: number;
  /** The model the thread ran on, or null when Codex does not say. */
  model: string | null;
  /** The thread's working folder, or null when Codex does not say. */
  cwd: string | null;
  /** Everything Codex counted for the thread: input, output and cache read, with no split. */
  tokens: number;
}

export interface CodexThreadTotalsPort {
  /**
   * Every thread with tokens, or null when Codex keeps no such record or it cannot be read.
   * Never throws.
   */
  read(): readonly CodexThread[] | null;
}
