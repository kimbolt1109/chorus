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
 *
 * A read that fails while Codex has the database locked, or for any other reason after an earlier
 * good read, returns that last good read, so a lock never makes thousands of threads drop out of
 * the totals for a moment. Null means there has been no good read, the file is gone, or its layout
 * is not the one read.
 */
export class CodexThreadTotalsReader implements CodexThreadTotalsPort {
  private cached: { stamp: string; value: readonly CodexThread[] | null } | null = null;

  constructor(private readonly options: CodexThreadTotalsReaderOptions) {}

  read(): readonly CodexThread[] | null {
    let file: string | null;
    try {
      file = latestStateFile(this.options.codexHome);
    } catch (error: unknown) {
      return isMissing(error) ? this.gone() : this.lastGood();
    }
    if (file === null) return this.gone();
    const main = stampOf(file);
    if (main === null) return this.gone();

    const stamp = `${main}|${stampOf(`${file}-wal`) ?? "absent"}`;
    if (this.cached?.stamp === stamp) return this.cached.value;
    try {
      const value = readThreads(file);
      this.cached = { stamp, value };
      return value;
    } catch {
      // Busy, locked or unreadable this time. The old stamp stays, so the next read tries again.
      return this.lastGood();
    }
  }

  /** The file is not there: nothing is held for it, and a file that comes back is read afresh. */
  private gone(): null {
    this.cached = null;
    return null;
  }

  private lastGood(): readonly CodexThread[] | null {
    return this.cached?.value ?? null;
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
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

/** The size and modified time of a file, or null when it is not there. */
function stampOf(path: string): string | null {
  try {
    const { size, mtimeMs } = statSync(path);
    return `${size}:${mtimeMs}`;
  } catch {
    return null;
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
