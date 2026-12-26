import type { Preferences, TurnItem } from "@chorus/core";

export type StreamingMode = Preferences["streaming"];

export const DEFAULT_PARAGRAPH_FLUSH_MS = 400;
/**
 * A running reasoning block or command is saved again only when its text is this many times longer,
 * so all the saved copies together stay a small multiple of the final one. The text in between
 * goes to the live stream, not to the database.
 */
const SNAPSHOT_GROWTH = 4;

export interface ParagraphBufferOptions {
  getMode: () => StreamingMode;
  onFlush: (runId: string, item: TurnItem) => void;
  flushIntervalMs?: number;
}

type AssistantItem = Extract<TurnItem, { type: "assistant_message" }>;
type GrowingItem = Extract<TurnItem, { type: "reasoning" | "command" }>;

/** The newest version of a growing item, and the one the store has. */
interface HeldSnapshot {
  runId: string;
  item: GrowingItem;
  saved: GrowingItem;
}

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
 * Reasoning and command snapshots flush when they first appear, when anything but their streamed
 * text changes, and when that text has grown fourfold.
 * Terminal snapshots (completed, interrupted, failed, declined, or streaming=false) flush at once.
 */
export class ParagraphBuffer {
  private readonly getMode: () => StreamingMode;
  private readonly onFlush: (runId: string, item: TurnItem) => void;
  private readonly flushIntervalMs: number;
  private readonly entries = new Map<string, BufferedEntry>();
  private readonly held = new Map<string, HeldSnapshot>();

  constructor(options: ParagraphBufferOptions) {
    this.getMode = options.getMode;
    this.onFlush = options.onFlush;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_PARAGRAPH_FLUSH_MS;
  }

  push(runId: string, item: TurnItem): void {
    if (item.type === "reasoning" || item.type === "command") {
      this.pushGrowing(runId, item);
      return;
    }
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

  private pushGrowing(runId: string, item: GrowingItem): void {
    const key = `${runId}:${item.id}`;
    if (isSettledGrowing(item)) {
      this.held.delete(key);
      this.onFlush(runId, item);
      return;
    }
    const held = this.held.get(key);
    if (held !== undefined && !isWorthSaving(held.saved, item)) {
      held.item = item;
      return;
    }
    this.held.set(key, { runId, item, saved: item });
    this.onFlush(runId, item);
  }

  flushAll(): void {
    const held = [...this.held.values()];
    this.held.clear();
    for (const { runId, item, saved } of held) {
      if (item !== saved) this.onFlush(runId, item);
    }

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
    this.held.clear();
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

function isSettledGrowing(item: GrowingItem): boolean {
  if (item.type === "reasoning" && !item.streaming) return true;
  return item.status !== "running" && item.status !== "pending";
}

function isWorthSaving(saved: GrowingItem, next: GrowingItem): boolean {
  if (next.status !== saved.status) return true;
  if (next.type === "command" && saved.type === "command") {
    if (next.command !== saved.command || next.cwd !== saved.cwd) return true;
    if (next.exitCode !== saved.exitCode) return true;
  }
  const length = streamedText(next).length;
  const savedLength = streamedText(saved).length;
  return length > savedLength && length >= savedLength * SNAPSHOT_GROWTH;
}

/** The part of a growing item that arrives piece by piece. */
function streamedText(item: GrowingItem): string {
  return item.type === "reasoning" ? item.text : (item.outputPreview ?? "");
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
