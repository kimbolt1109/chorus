import { LogEntrySchema, type LogEntry } from "@chorus/core";

/** How many recent log lines the server keeps for the Maintenance diagnostics panel. */
export const LOG_BUFFER_CAPACITY = 500;

/**
 * Holds the last few log lines in memory. Lines arrive already redacted by `logger.ts`, and only
 * well-formed `LogEntry` JSON is kept, so a caller can never smuggle a raw secret in here.
 */
export class LogRingBuffer {
  private readonly entries: LogEntry[] = [];

  /** Parses one JSON log line; a line that is not a `LogEntry` is dropped. */
  record(line: string): void {
    const parsed = parseLogLine(line);
    if (parsed !== null) this.push(parsed);
  }

  push(entry: LogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > LOG_BUFFER_CAPACITY) {
      this.entries.splice(0, this.entries.length - LOG_BUFFER_CAPACITY);
    }
  }

  /** Newest first: the last `limit` entries, or fewer when the buffer is still filling. */
  recent(limit: number): LogEntry[] {
    if (limit <= 0) return [];
    return this.entries.slice(-limit).reverse();
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }
}

function parseLogLine(line: string): LogEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = LogEntrySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The process-wide buffer `logger.ts` writes into and the Maintenance panel reads from. */
export const logBuffer = new LogRingBuffer();
