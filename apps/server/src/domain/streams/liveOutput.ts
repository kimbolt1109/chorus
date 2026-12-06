/**
 * Live, unpersisted text streams: a running command's output (`output:<threadId>:<itemId>`) and
 * terminal sessions (`terminal:<terminalId>`). Each key keeps a bounded tail so a subscriber that
 * arrives late first gets the tail as one "replace", then every later chunk as "append".
 */
export type LiveOutputKey = `output:${string}:${string}` | `terminal:${string}`;

export type LiveOutputEndReason = "removed" | "closed";

export interface LiveOutputSink {
  write(mode: "replace" | "append", text: string): void;
  end(reason: LiveOutputEndReason): void;
}

/** Characters kept per key for late subscribers. */
export const LIVE_OUTPUT_TAIL_CHARS = 262_144;

interface Channel {
  tail: string;
  sinks: Set<LiveOutputSink>;
}

export function outputKey(threadId: string, itemId: string): LiveOutputKey {
  return `output:${threadId}:${itemId}`;
}

export function terminalKey(terminalId: string): LiveOutputKey {
  return `terminal:${terminalId}`;
}

export class LiveOutputHub {
  private readonly channels = new Map<LiveOutputKey, Channel>();

  constructor(private readonly tailChars: number = LIVE_OUTPUT_TAIL_CHARS) {}

  /** Adds a chunk; creates the key on first use. */
  append(key: LiveOutputKey, text: string): void {
    if (text.length === 0) return;
    const channel = this.open(key);
    channel.tail = keepTail(channel.tail + text, this.tailChars);
    for (const sink of channel.sinks) sink.write("append", text);
  }

  /** Replaces the whole text (e.g. a CLI that re-sends the full output). */
  replace(key: LiveOutputKey, text: string): void {
    const channel = this.open(key);
    channel.tail = keepTail(text, this.tailChars);
    for (const sink of channel.sinks) sink.write("replace", channel.tail);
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
    sink.write("replace", channel.tail);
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
      channel = { tail: "", sinks: new Set() };
      this.channels.set(key, channel);
    }
    return channel;
  }
}

function keepTail(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}
