/** The four token counts Claude Code keeps for one model. */
export interface ClaudeLifetimeKinds {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** What Claude Code reports for one local calendar day: one total per model, cache tokens included. */
export interface ClaudeLifetimeDay {
  /** Local calendar day, YYYY-MM-DD. */
  date: string;
  byModel: Readonly<Record<string, number>>;
}

/**
 * Claude Code's own running totals (its stats cache). They outlive the transcripts Claude Code
 * deletes, so they are the only record of the older history.
 */
export interface ClaudeLifetime {
  /**
   * The last local calendar day (YYYY-MM-DD) the cache names. The cache can lag behind today, and
   * Claude Code reads the transcripts again from this day on, so the totals are taken to hold
   * only the days before it.
   */
  computedThrough: string;
  /** Every token Claude Code counted, per model. */
  byModel: Readonly<Record<string, ClaudeLifetimeKinds>>;
  /** One total per day and model, in date order, with no split into the four kinds. */
  daily: readonly ClaudeLifetimeDay[];
  /** When Claude Code's first session began (an ISO instant), or null when it is not recorded. */
  firstSessionDate: string | null;
  /**
   * How many sessions Claude Code counted before `computedThrough`, or null when the cache names
   * no usable count. Its transcripts for the older ones are gone, so the stored rows hold fewer.
   */
  totalSessions: number | null;
}

export interface ClaudeLifetimePort {
  /** The current totals, or null when Claude Code keeps none or they cannot be read. Never throws. */
  read(): ClaudeLifetime | null;
}
