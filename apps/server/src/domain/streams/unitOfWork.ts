import type { StoredEvent, Store, StoreWriter, StreamKey } from "@/domain/persistence/store.js";

import type { StreamHub } from "./streamHub.js";

/** Where writes go that nobody waits for an answer to. */
export interface StoreWrites {
  run(write: (tx: StoreWriter) => void): void;
}

/** Runs a write transaction and publishes the events it appended, but only once it has committed. */
export class UnitOfWork {
  constructor(
    private readonly store: Store,
    private readonly hub: StreamHub,
  ) {}

  run<T>(fn: (tx: StoreWriter) => T): T {
    const appended: StoredEvent[] = [];
    const result = this.store.transaction((tx) => fn(recordAppends(tx, appended)));
    this.hub.publish(appended);
    return result;
  }
}

function recordAppends(tx: StoreWriter, appended: StoredEvent[]): StoreWriter {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "appendEvent") {
        return (stream: StreamKey, event: { type: string }): StoredEvent => {
          const stored = target.appendEvent(stream, event);
          appended.push(stored);
          return stored;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
