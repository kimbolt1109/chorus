import { getLogger, type Logger } from "@/lib/logger.js";

import { readString, type Row } from "./rowCodec.js";

/** What a list read does with a stored row it cannot decode: leave it out, or throw. */
export type UnreadableRowHandler = (source: { table: string; id: string }, error: unknown) => void;

/**
 * Remembers the stored rows that list reads left out and logs each one once. A row is unreadable
 * when it is damaged or was written by a newer version, so it is never changed or deleted here.
 */
export class UnreadableRows {
  private readonly seen = new Set<string>();

  constructor(private readonly logger: Logger = getLogger("store")) {}

  /** How many different rows were left out since the server started. */
  get count(): number {
    return this.seen.size;
  }

  readonly leaveOut: UnreadableRowHandler = ({ table, id }, error) => {
    const key = `${table}/${id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`Left out an unreadable row, which stays stored. ${reason}`, {
      table,
      rowId: id,
    });
  };
}

/** For a list that decides what to write: a partial one would lead to a wrong change. */
export const rejectUnreadableRow: UnreadableRowHandler = (_source, error) => {
  throw error;
};

/** Decodes the rows in order; each must carry its id in the `id` column. */
export function readRows<T>(
  table: string,
  rows: readonly Row[],
  read: (row: Row) => T,
  onUnreadable: UnreadableRowHandler,
): T[] {
  const values: T[] = [];
  for (const row of rows) {
    try {
      values.push(read(row));
    } catch (error) {
      onUnreadable({ table, id: readString(row, "id") }, error);
    }
  }
  return values;
}
