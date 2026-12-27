import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { ConflictError } from "@chorus/core";

/** Stays empty. What counts is SQLite's lock on it, which the system frees when the process ends. */
const LOCK_FILE = "server.lock";
const DATABASE_FILE = "chorus.sqlite";
/** A server that was asked to stop may take 8 seconds (`SHUTDOWN_LIMIT_MS` in index.ts). */
const WAIT_MS = 9_000;
/** For a lock file that cannot be used at all, in case something holds it for a moment only. */
const PROBLEM_WAIT_MS = 1_000;
const RETRY_MS = 200;
const SQLITE_BUSY = 5;

/** The right to use a data folder, for as long as this process holds on to it. */
export interface DataFolderLock {
  /** Why the folder is used without a lock of its own, or null. */
  readonly problem: unknown;
  release(): void;
}

/** Somebody else uses the data folder. The message is for the owner. */
export class DataFolderInUseError extends ConflictError {
  constructor(
    message: string,
    /** False for an Uriel up to 0.2.11 and for other programs, which take no lock. */
    readonly byUriel: boolean,
  ) {
    super(message);
  }
}

export interface DataFolderLockOptions {
  readonly waitMs?: number;
  /** Called once, when another server has the folder and this one starts to wait for it. */
  readonly onWaiting?: () => void;
}

/**
 * Takes the data folder for this process: with two servers on one folder, the second would treat the
 * first one's live work as left over from a crash. Waits for a server that is just stopping, and
 * throws a DataFolderInUseError when the folder stays in use. A lock file that cannot be used does not
 * stop a server that is alone: nobody else having the database open is then enough.
 */
export async function lockDataFolder(
  dataDir: string,
  options: DataFolderLockOptions = {},
): Promise<DataFolderLock> {
  mkdirSync(dataDir, { recursive: true });
  const startedAt = Date.now();
  const waitMs = options.waitMs ?? WAIT_MS;
  let isWaiting = false;
  for (;;) {
    const attempt = tryLock(dataDir);
    if ("lock" in attempt) return attempt.lock;
    const waitedMs = Date.now() - startedAt;
    if (attempt.refusal === null) {
      if (waitedMs >= Math.min(waitMs, PROBLEM_WAIT_MS)) {
        return { problem: attempt.problem, release: () => undefined };
      }
    } else {
      if (waitedMs >= waitMs) throw attempt.refusal;
      if (!isWaiting) options.onWaiting?.();
      isWaiting = true;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}

type Attempt =
  | { readonly lock: DataFolderLock }
  /** Somebody else uses the folder. */
  | { readonly refusal: DataFolderInUseError }
  /** Nobody else does, but the lock file cannot be used. */
  | { readonly refusal: null; readonly problem: unknown };

function tryLock(dataDir: string): Attempt {
  const databasePath = join(dataDir, DATABASE_FILE);
  let held: DatabaseSync | null = null;
  try {
    held = new DatabaseSync(join(dataDir, LOCK_FILE), { timeout: 0 });
    held.exec("BEGIN EXCLUSIVE");
  } catch (problem) {
    held?.close();
    if (!isBusy(problem)) {
      return isOpenElsewhere(databasePath)
        ? { refusal: databaseInUse(databasePath) }
        : { refusal: null, problem };
    }
    return {
      refusal: new DataFolderInUseError(
        `Uriel is already open and uses ${dataDir}; quit it first, from its tray icon or in its terminal, and try again.`,
        true,
      ),
    };
  }
  if (isOpenElsewhere(databasePath)) {
    held.close();
    return { refusal: databaseInUse(databasePath) };
  }
  const lock = held;
  return { lock: { problem: null, release: () => lock.close() } };
}

function databaseInUse(databasePath: string): DataFolderInUseError {
  return new DataFolderInUseError(
    `An older Uriel, or another program, has ${databasePath} open; close it and try again.`,
    false,
  );
}

/**
 * Whether anybody has the database open. A connection to a WAL database keeps a shared lock on it for
 * as long as it is open, so this also finds the servers up to 0.2.11, which take no lock of their own.
 */
function isOpenElsewhere(databasePath: string): boolean {
  if (!existsSync(databasePath)) return false;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(databasePath, { timeout: 0 });
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.exec("BEGIN IMMEDIATE");
    db.exec("ROLLBACK");
    return false;
  } catch (error) {
    // Anything else, a damaged file for one, is for the server to report when it opens the database.
    return isBusy(error);
  } finally {
    db?.close();
  }
}

function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { errcode } = error as { errcode?: unknown };
  // The low byte is the kind of failure; the rest only says more about it.
  return typeof errcode === "number" && (errcode & 0xff) === SQLITE_BUSY;
}
