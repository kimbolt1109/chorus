import type { Preferences, TurnItem } from "@chorus/core";

export type StreamingMode = Preferences["streaming"];

export const DEFAULT_PARAGRAPH_FLUSH_MS = 400;

export interface ParagraphBufferOptions {
  getMode: () => StreamingMode;
  onFlush: (runId: string, item: TurnItem) => void;
  flushIntervalMs?: number;
}

type AssistantItem = Extract<TurnItem, { type: "assistant_message" }>;

interface BufferedEntry {
  runId: string;
  item: AssistantItem;
  dirty: boolean;
  lastBreakEnd: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Coalesces streaming assistant_message snapshots according to Preferences.streaming:
 * - "paragraph": flushes at double-newline paragraph boundaries or every <= 400 ms.
 * - "turn": holds streaming snapshots until item completion or turn end.
 * Terminal snapshots (completed, interrupted, failed, declined, or streaming=false) flush at once.
 */
export class ParagraphBuffer {
  private readonly getMode: () => StreamingMode;
  private readonly onFlush: (runId: string, item: TurnItem) => void;
  private readonly flushIntervalMs: number;
  private readonly entries = new Map<string, BufferedEntry>();

  constructor(options: ParagraphBufferOptions) {
    this.getMode = options.getMode;
    this.onFlush = options.onFlush;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_PARAGRAPH_FLUSH_MS;
  }

  push(runId: string, item: TurnItem): void {
    if (item.type !== "assistant_message") {
      this.onFlush(runId, item);
      return;
    }

    const key = `${runId}:${item.id}`;
    if (isTerminalAssistant(item)) {
      const existing = this.entries.get(key);
      if (existing !== undefined) {
        clearEntryTimer(existing);
        this.entries.delete(key);
      }
      this.onFlush(runId, item);
      return;
    }

    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = { runId, item, dirty: true, lastBreakEnd: 0, timer: null };
      this.entries.set(key, entry);
    } else {
      entry.runId = runId;
      entry.item = item;
      entry.dirty = true;
    }

    if (this.getMode() === "turn") {
      clearEntryTimer(entry);
      return;
    }

    const breakEnd = lastParagraphBreakEnd(item.text);
    if (breakEnd > entry.lastBreakEnd) {
      clearEntryTimer(entry);
      entry.lastBreakEnd = breakEnd;
      entry.dirty = false;
      this.onFlush(entry.runId, entry.item);
      return;
    }

    if (entry.timer === null) {
      const target = entry;
      const timer = setTimeout(() => {
        target.timer = null;
        if (!target.dirty) return;
        target.dirty = false;
        target.lastBreakEnd = Math.max(
          target.lastBreakEnd,
          lastParagraphBreakEnd(target.item.text),
        );
        this.onFlush(target.runId, target.item);
      }, this.flushIntervalMs);
      timer.unref();
      entry.timer = timer;
    }
  }

  flushAll(): void {
    const snapshot = [...this.entries.values()];
    this.entries.clear();
    for (const entry of snapshot) {
      clearEntryTimer(entry);
      if (entry.dirty) {
        entry.dirty = false;
        this.onFlush(entry.runId, entry.item);
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      clearEntryTimer(entry);
    }
    this.entries.clear();
  }
}

function isTerminalAssistant(item: Extract<TurnItem, { type: "assistant_message" }>): boolean {
  return (
    !item.streaming ||
    item.status === "completed" ||
    item.status === "interrupted" ||
    item.status === "failed" ||
    item.status === "declined"
  );
}

function clearEntryTimer(entry: BufferedEntry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function lastParagraphBreakEnd(text: string): number {
  let end = 0;
  const pattern = /\r?\n\r?\n/g;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    end = match.index + match[0].length;
  }
  return end;
}
