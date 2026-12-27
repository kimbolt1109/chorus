import type { Preferences, TurnItem } from "@chorus/core";

import type { ItemStreams } from "@/domain/streams/liveOutput.js";

export type StreamingMode = Preferences["streaming"];

export const DEFAULT_PARAGRAPH_FLUSH_MS = 400;
/**
 * A running message, reasoning block or command is saved again only when its text is this many
 * times longer, so all the saved copies together stay a small multiple of the final one. The text
 * in between goes to the live stream, not to the database.
 */
const SNAPSHOT_GROWTH = 4;
/** A message that readers see grow is saved at least this often, for a server that is killed. */
const MESSAGE_SAVE_MS = 30_000;
/** Characters in the longest paragraph break: two line ends of two characters each. */
const LONGEST_BREAK = 4;

export interface ParagraphBufferOptions {
  getMode: () => StreamingMode;
  onFlush: (runId: string, item: TurnItem) => void;
  /** Where a running message is shown between two saved copies. */
  live: ItemStreams;
  /** Told when saving on the timer failed. The next save, or the end of the turn, has the text. */
  onFailedSave?: (error: unknown) => void;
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

/** A message that is still being written. */
interface RunningMessage {
  runId: string;
  item: AssistantItem;
  /** The version the store has, or null before the first one. */
  saved: AssistantItem | null;
  savedAt: number;
  /** The text its live stream was last brought to, or undefined before that opens. */
  shown: string | undefined;
  /** Where the last paragraph break ends, and how much of the text was searched for one. */
  breakEnd: number;
  searched: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Decides when a reader sees a running item grow, and which of its versions are saved.
 *
 * Messages follow Preferences.streaming:
 * - "paragraph": shown on their live stream at double-newline paragraph boundaries or every
 *   <= 400 ms, and saved at the first of those moments, whenever the text has grown fourfold and
 *   when the last saved copy is 30 seconds old.
 * - "turn": neither shown nor saved until the message completes or the turn ends.
 * Reasoning and command snapshots are saved when they first appear, when anything but their streamed
 * text changes, and when that text has grown fourfold.
 * Terminal snapshots (completed, interrupted, failed, declined, or streaming=false) are saved at once.
 */
export class ParagraphBuffer {
  private readonly getMode: () => StreamingMode;
  private readonly onFlush: (runId: string, item: TurnItem) => void;
  private readonly live: ItemStreams;
  private readonly onFailedSave: (error: unknown) => void;
  private readonly flushIntervalMs: number;
  private readonly messages = new Map<string, RunningMessage>();
  private readonly held = new Map<string, HeldSnapshot>();

  constructor(options: ParagraphBufferOptions) {
    this.getMode = options.getMode;
    this.onFlush = options.onFlush;
    this.live = options.live;
    this.onFailedSave = options.onFailedSave ?? (() => undefined);
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_PARAGRAPH_FLUSH_MS;
  }

  push(runId: string, item: TurnItem): void {
    if (item.type === "assistant_message") this.pushMessage(runId, item);
    else if (item.type === "reasoning" || item.type === "command") this.pushGrowing(runId, item);
    else this.onFlush(runId, item);
  }

  private pushMessage(runId: string, item: AssistantItem): void {
    const key = `${runId}:${item.id}`;
    let message = this.messages.get(key);
    if (isTerminalAssistant(item)) {
      if (message !== undefined) this.endMessage(key, message);
      this.onFlush(runId, item);
      return;
    }

    if (message === undefined) {
      message = {
        runId,
        item,
        saved: null,
        savedAt: 0,
        shown: undefined,
        breakEnd: 0,
        searched: 0,
        timer: null,
      };
      this.messages.set(key, message);
    } else {
      message.item = item;
    }

    if (this.getMode() === "turn") {
      clearMessageTimer(message);
      return;
    }
    if (passParagraphBreak(message)) {
      this.release(message);
      return;
    }
    if (message.timer === null) {
      const target = message;
      message.timer = setTimeout(() => {
        try {
          this.release(target);
        } catch (error) {
          this.onFailedSave(error);
        }
      }, this.flushIntervalMs);
      message.timer.unref();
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

  /** Saves the newest version of everything that is running, which goes on afterwards. */
  flushAll(): void {
    const held = [...this.held.values()];
    this.held.clear();
    for (const { runId, item, saved } of held) {
      if (item !== saved) this.onFlush(runId, item);
    }
    for (const message of this.messages.values()) this.save(message);
  }

  /** Saves what readers see of a run's messages, and shows them nothing new. */
  saveShown(runId: string): void {
    for (const message of this.messages.values()) {
      const { item, saved, shown } = message;
      if (message.runId !== runId || shown === undefined || shown === saved?.text) continue;
      const visible = shown === item.text ? item : { ...item, text: shown };
      this.onFlush(runId, visible);
      message.saved = visible;
      message.savedAt = Date.now();
    }
  }

  /**
   * Saves what is held and closes the messages of a run that is over. With `agentsGoOn` its
   * background agents are still writing theirs, so those stay open.
   */
  finishRun(runId: string, { agentsGoOn = false }: { agentsGoOn?: boolean } = {}): void {
    this.flushAll();
    for (const [key, message] of this.messages) {
      if (message.runId !== runId) continue;
      if (agentsGoOn && message.item.parentItemId !== undefined) continue;
      this.endMessage(key, message);
    }
  }

  clear(): void {
    for (const [key, message] of this.messages) this.endMessage(key, message);
    this.held.clear();
  }

  private release(message: RunningMessage): void {
    const { item, saved, savedAt } = message;
    const isDue = Date.now() - savedAt >= MESSAGE_SAVE_MS;
    if (saved === null || isDue || isMessageWorthSaving(saved, item)) this.save(message);
    else this.show(message);
  }

  private show(message: RunningMessage): void {
    clearMessageTimer(message);
    this.live.show(message.item.id, message.shown, message.item.text);
    message.shown = message.item.text;
  }

  /** The live stream goes first: whoever hears of a saved copy may join the stream at once. */
  private save(message: RunningMessage): void {
    if (message.item === message.saved) return;
    this.show(message);
    const { item } = message;
    this.onFlush(message.runId, item);
    message.saved = item;
    message.savedAt = Date.now();
  }

  private endMessage(key: string, message: RunningMessage): void {
    clearMessageTimer(message);
    this.messages.delete(key);
    if (message.shown !== undefined) this.live.end(message.item.id);
  }
}

function isTerminalAssistant(item: AssistantItem): boolean {
  return !item.streaming || (item.status !== "running" && item.status !== "pending");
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
  return hasGrown(streamedText(saved), streamedText(next));
}

/** A rewritten text is saved too: clients take the longer of the saved and the live one. */
function isMessageWorthSaving(saved: AssistantItem, next: AssistantItem): boolean {
  if (next.status !== saved.status || !next.text.startsWith(saved.text)) return true;
  return hasGrown(saved.text, next.text);
}

function hasGrown(saved: string, next: string): boolean {
  return next.length > saved.length && next.length >= saved.length * SNAPSHOT_GROWTH;
}

/** The part of a growing item that arrives piece by piece. */
function streamedText(item: GrowingItem): string {
  return item.type === "reasoning" ? item.text : (item.outputPreview ?? "");
}

function clearMessageTimer(message: RunningMessage): void {
  if (message.timer === null) return;
  clearTimeout(message.timer);
  message.timer = null;
}

/**
 * Whether a paragraph ended in the text that came since the last call. Only that text is searched,
 * and the few characters before it, where a break may have begun.
 */
function passParagraphBreak(message: RunningMessage): boolean {
  const { text } = message.item;
  const pattern = /\r?\n\r?\n/g;
  pattern.lastIndex = Math.max(message.breakEnd, message.searched - LONGEST_BREAK + 1);
  message.searched = text.length;
  let passed = false;
  while (pattern.exec(text) !== null) {
    message.breakEnd = pattern.lastIndex;
    passed = true;
  }
  return passed;
}
