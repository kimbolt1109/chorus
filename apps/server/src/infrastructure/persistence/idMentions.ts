import type { StatementCache } from "./statementCache.js";

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/**
 * Where a message or a prompt that is still to be sent, or can be read again, is stored. Not the
 * transcript items: the files of a message sent into a running turn, which is stored only there,
 * are also listed in `kv` (see AttachmentUses).
 */
const SOURCES = [
  ["runs", "payload_json"],
  ["team_runs", "payload_json"],
  ["team_tasks", "payload_json"],
  ["team_messages", "payload_json"],
  ["workflows", "payload_json"],
  ["workflow_runs", "payload_json"],
  ["human_questions", "payload_json"],
  ["scheduled_tasks", "payload_json"],
  ["timers", "message"],
  ["councils", "state_json"],
  ["kv", "value_json"],
] as const;

/** The ids among `ids` (UUIDs in lower case) that occur in any stored message, prompt or setting. */
export function findMentionedIds(
  statements: StatementCache,
  ids: ReadonlySet<string>,
): Set<string> {
  const mentioned = new Set<string>();
  if (ids.size === 0) return mentioned;
  for (const [table, column] of SOURCES) {
    for (const row of statements.iterate(`SELECT ${column} AS text FROM ${table}`)) {
      for (const [match] of String(row["text"]).matchAll(UUID)) {
        const id = match.toLowerCase();
        if (ids.has(id)) mentioned.add(id);
      }
    }
  }
  return mentioned;
}
