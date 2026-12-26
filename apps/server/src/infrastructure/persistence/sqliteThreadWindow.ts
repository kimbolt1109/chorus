import { RUN_IS_UNFINISHED } from "./migrations.js";
import { readNumber, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";

/** The sizes and the newest items of runs, found without loading the items that are not sent. */

/** A field of the stored item, or null when the row is damaged. */
const field = (path: string): string =>
  `CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '${path}') END`;

const ITEM_COLUMNS = `run_id || '/' || item_id AS id, run_id, pos, payload_json,
  ${field("$.parentItemId")} AS parent_id`;

export function readRunSizes(statements: StatementCache, runIds: string[]): Map<string, number> {
  const rows = statements.many(
    `SELECT id, octet_length(payload_json)
       + (SELECT COALESCE(SUM(octet_length(payload_json)), 0) FROM items WHERE run_id = runs.id)
       + (SELECT COALESCE(SUM(octet_length(payload_json)), 0) FROM requests
          WHERE requests.thread_id = runs.thread_id AND requests.run_id = runs.id) AS bytes
     FROM runs WHERE id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(runIds)],
  );
  return new Map(rows.map((row) => [readString(row, "id"), readNumber(row, "bytes")]));
}

/**
 * The newest item rows of a run that fit in `maxBytes`, at least one, in order. Older rows are
 * added when a returned item is nested under them, or when they have not ended in a run that has
 * not ended either.
 */
export function readNewestItemRows(
  statements: StatementCache,
  runId: string,
  maxBytes: number,
): { rows: Row[]; omitted: number } {
  const firstPos = firstThatFits(statements, runId, maxBytes);
  const rows = statements.many(
    `SELECT ${ITEM_COLUMNS} FROM items WHERE run_id = ? AND pos >= ? ORDER BY pos`,
    [runId, firstPos],
  );
  const run = statements.one(`SELECT ${RUN_IS_UNFINISHED} AS live FROM runs WHERE id = ?`, [runId]);
  if (run?.["live"] === 1) {
    rows.push(
      ...statements.many(
        `SELECT ${ITEM_COLUMNS} FROM items
         WHERE run_id = ? AND pos < ? AND ${field("$.status")} IN ('pending', 'running')`,
        [runId, firstPos],
      ),
    );
  }

  const held = new Set(rows.map((row) => readString(row, "id")));
  // Grows while it is read, so the parents of an added parent are added too.
  for (const row of rows) {
    const parent = row["parent_id"];
    if (typeof parent !== "string" || held.has(`${runId}/${parent}`)) continue;
    held.add(`${runId}/${parent}`);
    const found = statements.one(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE run_id = ? AND item_id = ?`,
      [runId, parent],
    );
    if (found !== undefined) rows.push(found);
  }
  rows.sort((a, b) => readNumber(a, "pos") - readNumber(b, "pos"));
  const all = statements.one("SELECT COUNT(*) AS total FROM items WHERE run_id = ?", [runId]);
  return { rows, omitted: (all === undefined ? 0 : readNumber(all, "total")) - rows.length };
}

/** Walks back from the newest item and stops at the limit, so older ones are not even measured. */
function firstThatFits(statements: StatementCache, runId: string, maxBytes: number): number {
  let first: number | undefined;
  let bytes = 0;
  const newestFirst = statements.iterate(
    `SELECT pos, octet_length(payload_json) AS bytes FROM items
     WHERE run_id = ? ORDER BY pos DESC`,
    [runId],
  );
  for (const row of newestFirst) {
    bytes += readNumber(row, "bytes");
    if (first !== undefined && bytes > maxBytes) break;
    first = readNumber(row, "pos");
  }
  return first ?? 0;
}
