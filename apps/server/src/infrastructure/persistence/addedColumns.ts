import type { DatabaseSync } from "node:sqlite";

interface AddedColumn {
  readonly table: string;
  readonly column: string;
  readonly definition: string;
}

/**
 * Columns a table got after it shipped. They are not a migration, because a build refuses a
 * database with a higher `user_version` than its own, and going back to the previous release must
 * stay possible. An older build works on with them: it names the columns it writes, and each of
 * these has a default. Only add columns here that an older build may safely leave at that default.
 */
const ADDED_COLUMNS: readonly AddedColumn[] = [
  {
    table: "external_usage",
    column: "cache_write_1h_tokens",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "external_usage",
    column: "inherited_tokens",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
];

/** Adds the columns this build needs and the database does not have yet. */
export function addMissingColumns(db: DatabaseSync): void {
  if (ADDED_COLUMNS.every((added) => hasColumn(db, added))) return;
  // Another connection may be adding them too, so the lock comes before the second look.
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const added of ADDED_COLUMNS) {
      if (hasColumn(db, added)) continue;
      db.exec(`ALTER TABLE ${added.table} ADD COLUMN ${added.column} ${added.definition}`);
    }
    db.exec("COMMIT");
  } catch (cause) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw cause;
  }
}

function hasColumn(db: DatabaseSync, { table, column }: AddedColumn): boolean {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row["name"] === column);
}
