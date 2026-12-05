import type {
  EventLimits,
  StoredEvent,
  StoreReader,
  StreamKey,
} from "@/domain/persistence/store.js";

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
 */
export class StreamHub {
  private readonly subscriptions = new Map<StreamKey, Set<Subscription>>();

  constructor(private readonly deps: StreamHubDeps) {}

  /** Returns an idempotent unsubscribe function. */
  subscribe(stream: StreamKey, afterSeq: number | null, sink: StreamSink): () => void {
    const subscription: Subscription = { sink, lastSeq: afterSeq ?? 0 };
    let opening: Opening;
    try {
      opening = this.open(stream, afterSeq);
    } catch (error) {
      deliver(subscription, { kind: "end", reason: "error", message: describe(error) });
      return noop;
    }
    if (!opening.live) {
      deliverAll(subscription, opening.frames);
      return noop;
    }
    subscription.lastSeq = opening.seq;
    const unsubscribe = this.register(stream, subscription);
    if (!deliverAll(subscription, opening.frames)) {
      unsubscribe();
      return noop;
    }
    return unsubscribe;
  }

  /** Call after the transaction that wrote `events` has committed. */
  publish(events: StoredEvent[]): void {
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

  /** Reads the replay or snapshot frames. Synchronous, so nothing can interleave with it. */
  private open(stream: StreamKey, afterSeq: number | null): Opening {
    const replay = this.replay(stream, afterSeq);
    if (replay !== null) return replay;
    const snapshot = this.deps.snapshot(stream);
    if (snapshot === null) {
      return { frames: [{ kind: "end", reason: "removed" }], seq: 0, live: false };
    }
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

  private register(stream: StreamKey, subscription: Subscription): () => void {
    let subscribers = this.subscriptions.get(stream);
    if (subscribers === undefined) {
      subscribers = new Set();
      this.subscriptions.set(stream, subscribers);
    }
    subscribers.add(subscription);
    return () => this.remove(stream, subscription);
  }

  private remove(stream: StreamKey, subscription: Subscription): void {
    const subscribers = this.subscriptions.get(stream);
    if (subscribers === undefined) return;
    subscribers.delete(subscription);
    if (subscribers.size === 0) this.subscriptions.delete(stream);
  }
}

function noop(): void {}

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
