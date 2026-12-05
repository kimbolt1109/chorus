import type { ProviderEntry } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { EventLimits } from "@/domain/persistence/storeQueries.js";
import { readSnapshot } from "@/domain/streams/snapshots.js";
import { StreamHub, type StreamFrame, type StreamSink } from "@/domain/streams/streamHub.js";
import { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

import { createStepClock } from "./backends.js";

export class RecordingSink implements StreamSink {
  readonly frames: StreamFrame[] = [];

  send(frame: StreamFrame): void {
    this.frames.push(frame);
  }

  kinds(): string[] {
    return this.frames.map((frame) => frame.kind);
  }

  eventSeqs(): number[] {
    return this.frames.flatMap((frame) => (frame.kind === "event" ? [frame.seq] : []));
  }
}

export interface StreamRig {
  store: Store;
  hub: StreamHub;
  unitOfWork: UnitOfWork;
}

export interface StreamRigOptions {
  limits?: EventLimits;
  providers?: () => ProviderEntry[];
}

/** A hub, unit of work and in-memory store wired the way the composition root will. */
export function createStreamRig(options: StreamRigOptions = {}): StreamRig {
  const store = openSqliteStore({ path: ":memory:", clock: createStepClock() });
  const providers = options.providers ?? (() => []);
  const hub = new StreamHub({
    store,
    snapshot: (stream) =>
      readSnapshot(store, stream, { threadRuns: 5, teamMessages: 20, providers }),
    limits: options.limits ?? { maxEvents: 128, maxBytes: 1_048_576 },
  });
  return { store, hub, unitOfWork: new UnitOfWork(store, hub) };
}
