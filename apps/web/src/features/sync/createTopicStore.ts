import type { Topic } from "@chorus/core";

import type { RpcClient } from "@/lib/rpc/createRpcClient";

interface WireSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

interface Stream<Data, Event> {
  snapshot: WireSchema<Data>;
  event: WireSchema<Event>;
  apply(data: Data, event: Event): Data | null;
}

export interface TopicState<Data> {
  status: "loading" | "live" | "resyncing" | "ended";
  seq: number | null;
  data: Data | null;
}

export interface TopicStore<Data> {
  getSnapshot(): TopicState<Data>;
  subscribe(listener: () => void): () => void;
}

const IDLE_RETENTION_MS = 30_000;

export function createTopicStore<Data, Event>(
  client: RpcClient,
  topic: Topic,
  stream: Stream<Data, Event>,
): TopicStore<Data> {
  const initial: TopicState<Data> = { status: "loading", seq: null, data: null };
  const listeners = new Set<() => void>();
  let state = initial;
  let unsubscribe: (() => void) | undefined;
  let unlisten: (() => void) | undefined;
  let eviction: ReturnType<typeof setTimeout> | undefined;

  function publish(next: TopicState<Data>) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function stop() {
    unsubscribe?.();
    unlisten?.();
    unsubscribe = unlisten = undefined;
  }

  function end(seq = state.seq) {
    stop();
    publish({ status: "ended", seq, data: null });
  }

  function resync() {
    if (state.data !== null && state.status !== "resyncing") {
      publish({ ...state, status: "resyncing" });
    }
  }

  function invalid(kind: string) {
    console.warn("Invalid " + topic.kind + " " + kind + " payload");
    end();
  }

  function start() {
    unlisten = client.onStateChange((connection) => {
      if (connection === "reconnecting") resync();
    });
    const release = client.subscribe(topic, {
      snapshot(seq, value) {
        const snapshot = stream.snapshot.safeParse(value);
        if (!snapshot.success) return invalid("snapshot");
        const status = state.data === null ? "loading" : "resyncing";
        publish({ status, seq, data: snapshot.data });
      },
      event(seq, value) {
        if (state.data === null) return invalid("event before snapshot");
        if (state.seq !== null && seq <= state.seq) return;
        const event = stream.event.safeParse(value);
        if (!event.success) return invalid("event");
        const data = stream.apply(state.data, event.data);
        if (data === null) end(seq);
        else publish({ ...state, seq, data });
      },
      synced(seq) {
        if (state.data !== null) {
          publish({ ...state, status: "live", seq: Math.max(state.seq ?? 0, seq) });
        }
      },
      ended() {
        end();
      },
      resyncing: resync,
    });
    if (state.status === "ended") release();
    else unsubscribe = release;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      const notify = () => listener();
      listeners.add(notify);
      clearTimeout(eviction);
      if (unsubscribe === undefined && state.status !== "ended") start();
      return () => {
        if (!listeners.delete(notify) || listeners.size > 0) return;
        eviction = setTimeout(() => {
          stop();
          state = initial;
        }, IDLE_RETENTION_MS);
      };
    },
  };
}
