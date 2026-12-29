import type { StoredEvent, StoreReader, StreamKey } from "@/domain/persistence/store.js";
import type { EventLimits } from "@/domain/persistence/storeQueries.js";

import { parseStreamKey } from "./streamKey.js";

export type StreamFrame =
  | { kind: "snapshot"; seq: number; data: unknown }
  | { kind: "event"; seq: number; event: unknown }
  | { kind: "sync"; seq: number }
  | { kind: "end"; reason: "removed" | "overflow" | "error"; message?: string };

export interface StreamSink {
  send(frame: StreamFrame): void;
}

export interface StreamHubDeps {
  store: StoreReader;
  snapshot: (stream: StreamKey) => { seq: number; data: unknown } | null;
  /** A resume replays at most this much; beyond it the client gets a snapshot instead. */
  limits: EventLimits;
}

interface Opening {
  frames: StreamFrame[];
  /** Highest seq the frames cover. */
  seq: number;
  /** False when the stream ended instead of opening. */
  live: boolean;
}

interface Subscription {
  readonly sink: StreamSink;
  /** Highest seq already delivered; guards against sending an event twice. */
  lastSeq: number;
}

/**
 * Fans committed events out to subscribers. node:sqlite is synchronous and `publish` runs after
 * commit, so the read that seeds a subscription and its registration happen in one synchronous
 * call: no event can fall between the snapshot (or replay) and the live feed.
 *
 * A sink may commit while it is being sent a frame. Those events are queued and delivered, in
 * commit order, once the frame loop that triggered them has finished, so every subscriber sees
 * each event before any later one and an opening snapshot is always followed by its sync.
 */
export class StreamHub {
  private readonly subscriptions = new Map<StreamKey, Set<Subscription>>();
  private readonly pending: StoredEvent[][] = [];
  private delivering = false;

  constructor(private readonly deps: StreamHubDeps) {}

  /** Returns an idempotent unsubscribe function. */
  subscribe(stream: StreamKey, afterSeq: number | null, sink: StreamSink): () => void {
    const subscription: Subscription = { sink, lastSeq: afterSeq ?? 0 };
    const opening = this.openSafely(stream, afterSeq);
    if (opening.live) {
      subscription.lastSeq = opening.seq;
      this.register(stream, subscription);
    }
    this.whileDelivering(() => {
      const sent = deliverAll(subscription, opening.frames);
      if (!sent && opening.live) this.remove(stream, subscription);
    });
    return opening.live ? () => this.remove(stream, subscription) : noop;
  }

  /** Sends a snapshot to everybody on a stream, for a change to it that no stored event tells of. */
  refresh(stream: StreamKey): void {
    const subscribers = this.subscriptions.get(stream);
    if (subscribers === undefined) return;
    const { frames, seq, live } = this.openSafely(stream, null);
    if (!live) return;
    this.whileDelivering(() => {
      for (const subscription of [...subscribers]) {
        subscription.lastSeq = seq;
        if (!deliverAll(subscription, frames)) this.remove(stream, subscription);
      }
    });
  }

  /** Call after the transaction that wrote `events` has committed. */
  publish(events: StoredEvent[]): void {
    if (events.length === 0) return;
    this.pending.push(events);
    this.flush();
  }

  private flush(): void {
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (let batch = this.pending.shift(); batch !== undefined; batch = this.pending.shift()) {
        this.deliverBatch(batch);
      }
    } finally {
      this.delivering = false;
    }
  }

  /** Holds back publishes made by sinks while `task` sends frames, then delivers them. */
  private whileDelivering(task: () => void): void {
    const wasDelivering = this.delivering;
    this.delivering = true;
    try {
      task();
    } finally {
      this.delivering = wasDelivering;
      this.flush();
    }
  }

  private deliverBatch(events: StoredEvent[]): void {
    for (const event of events) {
      const subscribers = this.subscriptions.get(event.stream);
      if (subscribers === undefined) continue;
      for (const subscription of [...subscribers]) {
        if (event.seq <= subscription.lastSeq) continue;
        subscription.lastSeq = event.seq;
        const sent = deliver(subscription, { kind: "event", seq: event.seq, event: event.payload });
        if (!sent) this.remove(event.stream, subscription);
      }
    }
  }

  private openSafely(stream: StreamKey, afterSeq: number | null): Opening {
    try {
      return this.open(stream, afterSeq);
    } catch (error) {
      return {
        frames: [{ kind: "end", reason: "error", message: describe(error) }],
        seq: 0,
        live: false,
      };
    }
  }

  /** Reads the replay or snapshot frames. Synchronous, so nothing can interleave with it. */
  private open(stream: StreamKey, afterSeq: number | null): Opening {
    if (afterSeq !== null && (!Number.isInteger(afterSeq) || afterSeq < 0)) {
      return {
        frames: [
          { kind: "end", reason: "error", message: "afterSeq must be a non-negative integer" },
        ],
        seq: 0,
        live: false,
      };
    }
    const replay = this.replay(stream, afterSeq);
    if (replay !== null) return replay;
    const snapshot = this.deps.snapshot(stream);
    if (snapshot === null) return removed();
    return {
      frames: [
        { kind: "snapshot", seq: snapshot.seq, data: snapshot.data },
        { kind: "sync", seq: snapshot.seq },
      ],
      seq: snapshot.seq,
      live: true,
    };
  }

  private replay(stream: StreamKey, afterSeq: number | null): Opening | null {
    if (afterSeq === null) return null;
    if (!this.exists(stream)) return removed();
    const { store, limits } = this.deps;
    const head = store.headSeq(stream);
    if (afterSeq < store.prunedThrough(stream) || afterSeq > head) return null;
    const { events, complete } = store.readEvents(stream, afterSeq, limits);
    if (!complete) return null;
    const frames: StreamFrame[] = events.map((event) => ({
      kind: "event",
      seq: event.seq,
      event: event.payload,
    }));
    frames.push({ kind: "sync", seq: head });
    return { frames, seq: head, live: true };
  }

  /** A deleted thread keeps its events, so replay must not treat them as proof it still exists. */
  private exists(stream: StreamKey): boolean {
    const key = parseStreamKey(stream);
    switch (key.kind) {
      case "shell":
      case "automation":
      case "preferences":
        return true;
      case "thread":
        return this.deps.store.getThread(key.id) !== null;
      case "team":
        return this.deps.store.getTeamRun(key.id) !== null;
    }
  }

  private register(stream: StreamKey, subscription: Subscription): void {
    let subscribers = this.subscriptions.get(stream);
    if (subscribers === undefined) {
      subscribers = new Set();
      this.subscriptions.set(stream, subscribers);
    }
    subscribers.add(subscription);
  }

  private remove(stream: StreamKey, subscription: Subscription): void {
    const subscribers = this.subscriptions.get(stream);
    if (subscribers === undefined) return;
    subscribers.delete(subscription);
    if (subscribers.size === 0) this.subscriptions.delete(stream);
  }
}

function noop(): void {}

function removed(): Opening {
  return { frames: [{ kind: "end", reason: "removed" }], seq: 0, live: false };
}

function deliverAll(subscription: Subscription, frames: StreamFrame[]): boolean {
  return frames.every((frame) => deliver(subscription, frame));
}

/** False when the sink threw; the caller must then drop the subscription. */
function deliver(subscription: Subscription, frame: StreamFrame): boolean {
  try {
    subscription.sink.send(frame);
    return true;
  } catch {
    return false;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
