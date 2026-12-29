import { StoreRefusedError, type RefusalReason } from "@/domain/persistence/storeRefused.js";

/** SQLite's primary result codes for a write that can work later, unchanged. */
const REASON_OF_CODE = new Map<number, RefusalReason>([
  [5, "locked"], // SQLITE_BUSY
  [6, "locked"], // SQLITE_LOCKED
  [8, "readOnly"], // SQLITE_READONLY
  [10, "diskError"], // SQLITE_IOERR
  [13, "full"], // SQLITE_FULL
  [14, "diskError"], // SQLITE_CANTOPEN
]);

/** Runs a statement that writes, and says in the domain's words when SQLite refuses it for now. */
export function writing<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    const reason = refusalReason(error);
    throw reason === undefined ? error : new StoreRefusedError(reason, { cause: error });
  }
}

export function refusalReason(error: unknown): RefusalReason | undefined {
  if (!(error instanceof Error) || !("errcode" in error)) return undefined;
  const { errcode } = error;
  // The higher bits only add detail to the primary code.
  return typeof errcode === "number" ? REASON_OF_CODE.get(errcode & 0xff) : undefined;
}
