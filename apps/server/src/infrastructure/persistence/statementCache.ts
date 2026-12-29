import type {
  DatabaseSync,
  SQLInputValue,
  StatementResultingChanges,
  StatementSync,
} from "node:sqlite";

import { writing } from "./refusedWrites.js";
import type { Row } from "./rowCodec.js";

/** Prepares each distinct SQL text once per connection. */
export class StatementCache {
  private readonly prepared = new Map<string, StatementSync>();

  constructor(private readonly db: DatabaseSync) {}

  one(sql: string, params: SQLInputValue[] = []): Row | undefined {
    return this.statement(sql).get(...params);
  }

  many(sql: string, params: SQLInputValue[] = []): Row[] {
    return this.statement(sql).all(...params);
  }

  /**
   * The matching rows, one at a time. The statement is prepared afresh: a cached one would be
   * reset by the next call with the same SQL while the caller was still reading.
   */
  iterate(sql: string, params: SQLInputValue[] = []): IterableIterator<Row> {
    return this.db.prepare(sql).iterate(...params);
  }

  run(sql: string, params: SQLInputValue[] = []): StatementResultingChanges {
    return writing(() => this.statement(sql).run(...params));
  }

  private statement(sql: string): StatementSync {
    let statement = this.prepared.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.prepared.set(sql, statement);
    }
    return statement;
  }
}
