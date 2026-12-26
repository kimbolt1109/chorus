import { CouncilSummarySchema, type CouncilSummary } from "@chorus/core";

import type { CouncilPage, CouncilPageRequest } from "@/domain/council/councilPorts.js";
import { COUNCIL_LIST_QUESTION_MAX, cutQuestion } from "@/domain/council/councilSummary.js";

import { decodePayload, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";
import { readRows, type UnreadableRowHandler } from "./unreadableRows.js";

/**
 * SQLite takes the listed fields out of the state, which can hold megabytes of answers. A state
 * that is not JSON is passed on as it is, so that only its own row fails. One character more than
 * a list shows tells `cutQuestion` that the question goes on.
 */
const SUMMARY_JSON = `CASE WHEN json_valid(state_json) THEN json_object(
    'id', id,
    'question', substr(json_extract(state_json, '$.question'), 1, ${COUNCIL_LIST_QUESTION_MAX + 1}),
    'format', json_extract(state_json, '$.format'),
    'status', json_extract(state_json, '$.status'),
    'seats', json_extract(state_json, '$.seats'),
    'createdAt', created_at
  ) ELSE state_json END`;

export function readCouncilPage(
  statements: StatementCache,
  page: CouncilPageRequest,
  onUnreadable: UnreadableRowHandler,
): CouncilPage {
  const where: string[] = [];
  const params: (string | number | null)[] = [];
  if (page.projectId !== undefined) {
    where.push("project_id IS ?");
    params.push(page.projectId);
  }
  if (page.cursor !== undefined) {
    where.push("(created_at, id) < (SELECT created_at, id FROM councils WHERE id = ?)");
    params.push(page.cursor);
  }
  const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
  const rows = statements.many(
    `SELECT id, ${SUMMARY_JSON} AS summary_json FROM councils ${clause}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    [...params, page.limit + 1],
  );
  const shown = rows.slice(0, page.limit);
  // The last row of the page, readable or not: the next page goes on after it.
  const last = rows.length > page.limit ? shown.at(-1) : undefined;
  return {
    councils: readRows("councils", shown, toSummary, onUnreadable),
    nextCursor: last === undefined ? null : readString(last, "id"),
  };
}

function toSummary(row: Row): CouncilSummary {
  const summary = decodePayload(
    CouncilSummarySchema,
    { table: "councils", id: readString(row, "id") },
    readString(row, "summary_json"),
  );
  return { ...summary, question: cutQuestion(summary.question) };
}
