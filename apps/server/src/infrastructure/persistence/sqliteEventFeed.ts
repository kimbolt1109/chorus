import type { StoredEvent, StreamKey } from "@/domain/persistence/store.js";
import type { EventLimits } from "@/domain/persistence/storeQueries.js";

import { decodeJson, encodePayload, readNumber, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";

/** The `events` table: an append-only, resumable change feed with a pruned-through boundary. */
export class SqliteEventFeed {
  constructor(
    private readonly statements: StatementCache,
    private readonly clock: () => string,
  ) {}

  headSeq(stream: StreamKey): number {
    const row = this.statements.one(
      "SELECT COALESCE(MAX(seq), 0) AS head FROM events WHERE stream = ?",
      [stream],
    );
    const lastEvent = row === undefined ? 0 : readNumber(row, "head");
    return Math.max(lastEvent, this.prunedThrough(stream));
  }

  prunedThrough(stream: StreamKey): number {
    const row = this.statements.one("SELECT pruned_through FROM stream_bounds WHERE stream = ?", [
      stream,
    ]);
    return row === undefined ? 0 : readNumber(row, "pruned_through");
  }

  readEvents(
    stream: StreamKey,
    afterSeq: number,
    limits: EventLimits,
  ): { events: StoredEvent[]; complete: boolean } {
    const rows = this.statements.many(
      "SELECT seq, at, type, payload_json FROM events WHERE stream = ? AND seq > ? ORDER BY seq LIMIT ?",
      [stream, afterSeq, limits.maxEvents + 1],
    );
    const events: StoredEvent[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (events.length >= limits.maxEvents) return { events, complete: false };
      const json = readString(row, "payload_json");
      bytes += Buffer.byteLength(json, "utf8");
      if (bytes > limits.maxBytes) return { events, complete: false };
      events.push(toStoredEvent(row, stream, json));
    }
    return { events, complete: true };
  }

  append(stream: StreamKey, event: { type: string }): StoredEvent {
    const at = this.clock();
    const result = this.statements.run(
      "INSERT INTO events (stream, at, type, payload_json) VALUES (?, ?, ?, ?)",
      [stream, at, event.type, encodePayload(event)],
    );
    return { seq: Number(result.lastInsertRowid), stream, at, type: event.type, payload: event };
  }

  /** Records each stream's boundary before deleting, so a stale cursor can never replay a gap. */
  prune(olderThan: string): number {
    this.statements.run(
      `INSERT INTO stream_bounds (stream, pruned_through)
       SELECT stream, MAX(seq) FROM events WHERE at < ? GROUP BY stream
       ON CONFLICT (stream) DO UPDATE SET pruned_through = MAX(pruned_through, excluded.pruned_through)`,
      [olderThan],
    );
    const result = this.statements.run("DELETE FROM events WHERE at < ?", [olderThan]);
    return Number(result.changes);
  }
}

function toStoredEvent(row: Row, stream: StreamKey, json: string): StoredEvent {
  const seq = readNumber(row, "seq");
  return {
    seq,
    stream,
    at: readString(row, "at"),
    type: readString(row, "type"),
    payload: decodeJson({ table: "events", id: String(seq) }, json),
  };
}
