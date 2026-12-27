/**
 * Live, unpersisted text streams: a running command's output or a text that is being written
 * (`output:<threadId>:<itemId>`) and terminal sessions (`terminal:<terminalId>`). Each key keeps a
 * bounded tail so a subscriber that arrives late first gets the tail as one "replace", then every
 * later chunk as "append".
 */
import { OUTPUT_TAIL_CHARS } from "@chorus/core";

import { TextTail } from "./textTail.js";

export type LiveOutputKey = `output:${string}:${string}` | `terminal:${string}`;

export type LiveOutputEndReason = "removed" | "closed";

export interface LiveOutputSink {
  write(mode: "replace" | "append", text: string): void;
  end(reason: LiveOutputEndReason): void;
}

/** Characters kept per key for late subscribers. */
export const LIVE_OUTPUT_TAIL_CHARS = OUTPUT_TAIL_CHARS;

interface Channel {
  tail: TextTail;
  sinks: Set<LiveOutputSink>;
}

export function outputKey(threadId: string, itemId: string): LiveOutputKey {
  return `output:${threadId}:${itemId}`;
}

export function terminalKey(terminalId: string): LiveOutputKey {
  return `terminal:${terminalId}`;
}

/** The live streams of one thread's items, for a text that is handed over whole each time. */
export interface ItemStreams {
  /** Brings the stream to `text`; `shown` is what it was last brought to, if it is open. */
  show(itemId: string, shown: string | undefined, text: string): void;
  end(itemId: string): void;
}

export function itemStreams(hub: LiveOutputHub, threadId: string): ItemStreams {
  return {
    show: (itemId, shown, text) => hub.extend(outputKey(threadId, itemId), shown, text),
    end: (itemId) => hub.close(outputKey(threadId, itemId)),
  };
}

export class LiveOutputHub {
  private readonly channels = new Map<LiveOutputKey, Channel>();

  constructor(private readonly tailChars: number = LIVE_OUTPUT_TAIL_CHARS) {}

  /** Adds a chunk; creates the key on first use. */
  append(key: LiveOutputKey, text: string): void {
    if (text.length === 0) return;
    const channel = this.open(key);
    channel.tail.append(text);
    for (const sink of channel.sinks) sink.write("append", text);
  }

  /** Replaces the whole text (e.g. a CLI that re-sends the full output). */
  replace(key: LiveOutputKey, text: string): void {
    const channel = this.open(key);
    channel.tail.replace(text);
    const kept = channel.tail.toString();
    for (const sink of channel.sinks) sink.write("replace", kept);
  }

  /** Brings the key from `shown` to `text`, sending only the new part when there is one. */
  extend(key: LiveOutputKey, shown: string | undefined, text: string): void {
    if (shown !== undefined && text.startsWith(shown)) this.append(key, text.slice(shown.length));
    else this.replace(key, text);
  }

  /** Ends the key: subscribers get `end("removed")` and the tail is dropped. */
  close(key: LiveOutputKey): void {
    const channel = this.channels.get(key);
    if (channel === undefined) return;
    this.channels.delete(key);
    for (const sink of channel.sinks) sink.end("removed");
  }

  isOpen(key: LiveOutputKey): boolean {
    return this.channels.has(key);
  }

  /**
   * Sends the current tail as "replace" (also when empty, so the client can reset), then live
   * chunks. Subscribing to a key that is not open ends at once with "removed".
   */
  subscribe(key: LiveOutputKey, sink: LiveOutputSink): () => void {
    const channel = this.channels.get(key);
    if (channel === undefined) {
      sink.end("removed");
      return () => undefined;
    }
    channel.sinks.add(sink);
    sink.write("replace", channel.tail.toString());
    return () => {
      channel.sinks.delete(sink);
    };
  }

  /** Ends every subscriber with "closed" and forgets all keys (server shutdown). */
  shutdown(): void {
    const channels = [...this.channels.values()];
    this.channels.clear();
    for (const channel of channels) for (const sink of channel.sinks) sink.end("closed");
  }

  private open(key: LiveOutputKey): Channel {
    let channel = this.channels.get(key);
    if (channel === undefined) {
      channel = { tail: new TextTail(this.tailChars), sinks: new Set() };
      this.channels.set(key, channel);
    }
    return channel;
  }
}
