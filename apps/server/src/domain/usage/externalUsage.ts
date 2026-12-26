export type ExternalUsageSource = "claude_code" | "codex" | "opencode";

/** One counted step of a tool's own usage record. Counts only; never message text. */
export interface ExternalUsageRow {
  source: ExternalUsageSource;
  sessionId: string;
  /** Unique within a source. Claude: `${message.id}:${requestId ?? ""}`. Codex: `${sessionId}:${byte offset of the row}`. */
  messageKey: string;
  /** ISO 8601 time taken from the record. */
  at: string;
  model: string;
  /** The record's working folder, when it has one. */
  projectPath: string | null;
  /** Input tokens that were not served from cache. */
  inputTokens: number;
  /** Output tokens, reasoning included. */
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The part of `cacheWriteTokens` kept for one hour, which costs more; absent when there is none. */
  cacheWrite1hTokens?: number;
  /** The part of `outputTokens` that was reasoning; 0 when the tool does not say. */
  reasoningTokens: number;
  /**
   * Codex: tokens of the session this one was forked from, which its own running total goes on from.
   * They were counted in that session, so they are no use here. Absent when there are none.
   */
  inheritedTokens?: number;
  /** A cost the tool itself recorded; null when it records none. */
  reportedCostUsd: number | null;
  /** True when the record itself says Chorus started the session. */
  startedByChorus: boolean;
}

/** Where reading of one file stopped. `carry` is reader-private JSON kept between passes. */
export interface UsageFileCursor {
  path: string;
  size: number;
  mtimeMs: number;
  offset: number;
  carry: string | null;
}

export interface UsageFileRead {
  rows: ExternalUsageRow[];
  cursor: UsageFileCursor;
  /** Lines that looked like usage rows but could not be read. */
  skippedLines: number;
}

export interface ExternalUsageReader {
  readonly source: ExternalUsageSource;
  listFiles(): Promise<string[]>;
  readFile(path: string, previous: UsageFileCursor | null): Promise<UsageFileRead>;
}
