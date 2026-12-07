import type { DbStats, StoreReader, UsageRecord } from "@/domain/persistence/store.js";

import { SqliteReader } from "./sqliteReader.js";
import {
  countEvents,
  countUsageRecords,
  readDbStats,
  readUsageRecords,
} from "./sqliteUsageStats.js";

/** Adds the `usage_records` rows and the database-file statistics to the projection reader. */
export class SqliteUsageReader extends SqliteReader implements StoreReader {
  /** Newest first: every usage record settled at or after `sinceIso`. */
  listUsageRecords(sinceIso: string): UsageRecord[] {
    return readUsageRecords(this.statements, sinceIso);
  }

  countUsageRecords(olderThanIso: string): number {
    return countUsageRecords(this.statements, olderThanIso);
  }

  readDbStats(): DbStats {
    return readDbStats(this.statements);
  }

  countEvents(olderThanIso: string): number {
    return countEvents(this.statements, olderThanIso);
  }
}
