import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { CodexThread, CodexThreadTotalsPort } from "@/domain/usage/codexThreadTotals.js";

const STATE_FILE = /^state_(\d+)\.sqlite$/;
const COLUMNS = ["id", "created_at", "updated_at", "model", "cwd", "tokens_used"] as const;
/** A time this large is already in milliseconds; Codex writes seconds. */
const SECONDS_LIMIT = 100_000_000_000;

export interface CodexThreadTotalsReaderOptions {
  /** Codex's home folder, normally `~/.codex`. */
  codexHome: string;
}

/**
 * Reads the per-thread token totals Codex keeps in `<codexHome>/state_N.sqlite` (the highest N).
 * Codex deletes old rollout files but not this table. The database is opened read-only and never
 * written, and it is read again only when its size or modified time (or its log's) changes.
 */
export class CodexThreadTotalsReader implements CodexThreadTotalsPort {
  private cached: { stamp: string; value: readonly CodexThread[] | null } | null = null;

  constructor(private readonly options: CodexThreadTotalsReaderOptions) {}

  read(): readonly CodexThread[] | null {
    try {
      const file = latestStateFile(this.options.codexHome);
      if (file === null) {
        this.cached = null;
        return null;
      }
      const stamp = `${stampOf(file)}|${stampOf(`${file}-wal`)}`;
      if (this.cached?.stamp === stamp) return this.cached.value;
      const value = readThreads(file);
      this.cached = { stamp, value };
      return value;
    } catch {
      // Locked, half written or unreadable: Codex has nothing to add this time. The next read tries again.
      this.cached = null;
      return null;
    }
  }
}

/** The state database with the highest number, or null when there is none. */
function latestStateFile(codexHome: string): string | null {
  let best: { number: number; name: string } | null = null;
  for (const name of readdirSync(codexHome)) {
    const match = STATE_FILE.exec(name);
    if (match === null) continue;
    const number = Number(match[1]);
    if (best === null || number > best.number) best = { number, name };
  }
  return best === null ? null : join(codexHome, best.name);
}

function stampOf(path: string): string {
  try {
    const { size, mtimeMs } = statSync(path);
    return `${size}:${mtimeMs}`;
  } catch {
    return "absent";
  }
}

/** Every thread with tokens, or null when the database has no `threads` table in the layout read. */
function readThreads(path: string): CodexThread[] | null {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const found = new Set(
      db
        .prepare("PRAGMA table_info(threads)")
        .all()
        .map((column) => column.name),
    );
    if (!COLUMNS.every((column) => found.has(column))) return null;

    const threads: CodexThread[] = [];
    const rows = db
      .prepare(
        `SELECT id, created_at, updated_at, model, cwd, tokens_used FROM threads
         WHERE tokens_used > 0 ORDER BY created_at, id`,
      )
      .all();
    for (const row of rows) {
      const { id, created_at, updated_at, model, cwd, tokens_used } = row;
      if (typeof id !== "string" || id === "") continue;
      if (typeof tokens_used !== "number" || !Number.isFinite(tokens_used) || tokens_used <= 0) {
        continue;
      }
      const createdAtMs = toMs(created_at) ?? toMs(updated_at);
      if (createdAtMs === null) continue;
      threads.push({
        id,
        createdAtMs,
        updatedAtMs: toMs(updated_at) ?? createdAtMs,
        model: typeof model === "string" && model !== "" ? model : null,
        cwd: typeof cwd === "string" && cwd !== "" ? cwd : null,
        tokens: Math.round(tokens_used),
      });
    }
    return threads;
  } finally {
    db.close();
  }
}

function toMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value < SECONDS_LIMIT ? value * 1000 : value;
}
