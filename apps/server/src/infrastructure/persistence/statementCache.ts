import type {
  DatabaseSync,
  SQLInputValue,
  StatementResultingChanges,
  StatementSync,
} from "node:sqlite";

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

  run(sql: string, params: SQLInputValue[] = []): StatementResultingChanges {
    return this.statement(sql).run(...params);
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
