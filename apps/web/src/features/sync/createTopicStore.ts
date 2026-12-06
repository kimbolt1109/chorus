import type { Topic } from "@chorus/core";

import { log } from "@/lib/logger";
import type { RpcClient } from "@/lib/rpc/createRpcClient";

interface WireSchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { message: string };
      };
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
  endReason?: "removed" | "error" | "closed";
}

export interface TopicStore<Data> {
  getSnapshot(): TopicState<Data>;
  subscribe(listener: () => void): () => void;
}

const IDLE_RETENTION_MS = 30_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

interface Attempt {
  hasSnapshot: boolean;
  release?: () => void;
}

export function createTopicStore<Data, Event>(
  client: RpcClient,
  topic: Topic,
  stream: Stream<Data, Event>,
): TopicStore<Data> {
  const initial: TopicState<Data> = { status: "loading", seq: null, data: null };
  const listeners = new Set<() => void>();
  let state = initial;
  let attempt: Attempt | undefined;
  let unlisten: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = FIRST_RETRY_MS;
  let eviction: ReturnType<typeof setTimeout> | undefined;

  function publish(next: TopicState<Data>) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function releaseAttempt() {
    const previous = attempt;
    attempt = undefined;
    previous?.release?.();
  }

  function cancelRetry() {
    clearTimeout(retry);
    retry = undefined;
  }

  function stop() {
    cancelRetry();
    unlisten?.();
    unlisten = undefined;
    releaseAttempt();
  }

  function end(seq = state.seq) {
    stop();
    publish({ status: "ended", seq, data: null, endReason: "removed" });
  }

  function resync() {
    if (state.data !== null && state.status !== "resyncing") {
      publish({ ...state, status: "resyncing" });
    }
  }

  function canSubscribe() {
    return client.state !== "closed" && client.state !== "unauthorized";
  }

  function recover(reason: "error" | "closed") {
    releaseAttempt();
    if (canSubscribe()) {
      retry = setTimeout(() => {
        retry = undefined;
        if (canSubscribe()) start();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
    }
    publish({ ...state, status: "resyncing", endReason: reason });
  }

  function invalid(kind: "snapshot" | "event", issues: string) {
    log("warn", "Ignoring an invalid topic payload", { topic: topic.kind, type: kind, issues });
    recover("error");
  }

  function ensureStateListener() {
    unlisten ??= client.onStateChange((connection) => {
      if (connection === "reconnecting") resync();
      if ((connection === "closed" || connection === "unauthorized") && attempt === undefined) {
        cancelRetry();
        publish({ ...state, status: "resyncing", endReason: "closed" });
      }
      if (
        (connection === "connecting" || connection === "open") &&
        listeners.size > 0 &&
        attempt === undefined &&
        retry === undefined &&
        state.status !== "ended"
      ) {
        retryDelay = FIRST_RETRY_MS;
        publish({
          status: state.data === null ? "loading" : "resyncing",
          seq: state.seq,
          data: state.data,
        });
        start();
      }
    });
  }

  function start() {
    ensureStateListener();
    const current: Attempt = { hasSnapshot: false };
    attempt = current;
    const release = client.subscribe(topic, {
      snapshot(seq, value) {
        if (attempt !== current) return;
        const snapshot = stream.snapshot.safeParse(value);
        if (!snapshot.success) return invalid("snapshot", snapshot.error.message);
        current.hasSnapshot = true;
        const status = state.status === "loading" ? "loading" : "resyncing";
        publish({ ...state, status, seq, data: snapshot.data });
      },
      event(seq, value) {
        if (attempt !== current || !current.hasSnapshot || state.data === null) return;
        if (state.seq !== null && seq <= state.seq) return;
        const event = stream.event.safeParse(value);
        if (!event.success) return invalid("event", event.error.message);
        const data = stream.apply(state.data, event.data);
        if (data === null) end(seq);
        else publish({ ...state, seq, data });
      },
      synced(seq) {
        if (attempt !== current || !current.hasSnapshot || state.data === null) return;
        retryDelay = FIRST_RETRY_MS;
        publish({ status: "live", data: state.data, seq: Math.max(state.seq ?? 0, seq) });
      },
      ended(reason) {
        if (attempt !== current) return;
        if (reason === "removed") end();
        else recover(reason);
      },
      resyncing() {
        if (attempt !== current) return;
        current.hasSnapshot = false;
        resync();
      },
    });
    if (attempt === current) current.release = release;
    else release();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      const notify = () => listener();
      listeners.add(notify);
      clearTimeout(eviction);
      if (attempt === undefined && retry === undefined && state.status !== "ended") {
        ensureStateListener();
        if (canSubscribe()) start();
        else if (state.endReason !== "closed") {
          publish({ ...state, status: "resyncing", endReason: "closed" });
        }
      }
      return () => {
        if (!listeners.delete(notify) || listeners.size > 0) return;
        eviction = setTimeout(() => {
          stop();
          retryDelay = FIRST_RETRY_MS;
          state = initial;
        }, IDLE_RETENTION_MS);
      };
    },
  };
}
