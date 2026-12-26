import { createHash } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { DEFAULT_PREFERENCES, type UsageSummary, type UsageSummaryRange } from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import type { Store } from "@/domain/persistence/store.js";
import {
  SEED_NOW,
  SEED_PRICES,
  SEED_ROWS,
  seedCodexThreads,
  seedLifetime,
  seedUsageDatabase,
} from "@tests/support/usageSeed.js";

const RANGES: readonly UsageSummaryRange[] = ["today", "7d", "30d", "90d", "all"];

/**
 * Recorded from the implementation that loaded every row into memory before summarising it. The
 * fold that replaced it must reproduce it byte for byte, float sums included.
 */
const RECORDED_DIGEST = "42445237dcd1fc68d154738bdc9c4e437e5f9a97a1e9b7732f5abe76e9b8775c";

function summaryService(store: Store): UsageSummaryService {
  return new UsageSummaryService({
    store,
    scanner: { scan: async () => [] },
    getPreferences: () => ({ ...DEFAULT_PREFERENCES, customPrices: SEED_PRICES }),
    now: () => SEED_NOW,
    claudeLifetime: { read: seedLifetime },
    codexThreads: { read: seedCodexThreads },
  });
}

/** A full collection on demand, so heap growth is measured from live data only. */
function heapCollector(): () => void {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
}

describe("usage.summary over a 111,000-row database", () => {
  const zone = process.env.TZ;
  let store: Store;

  beforeAll(() => {
    process.env.TZ = "UTC";
    store = openSqliteStore({ path: ":memory:", clock: () => SEED_NOW.toISOString() });
    seedUsageDatabase(store);
  }, 300_000);

  afterAll(() => {
    store.close();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("holds less than 30 MB of live heap while it reads all the rows", () => {
    const collect = heapCollector();
    let read = 0;
    let peak = 0;
    // A full collection first, so what is measured is what the summary holds on to.
    const sample = (): void => {
      collect();
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    };
    const sampled = Object.create(store, {
      iterateExternalUsage: {
        value: function* (sinceIso: string | null) {
          for (const row of store.iterateExternalUsage(sinceIso)) {
            read += 1;
            if (read % 10_000 === 0) sample();
            yield row;
          }
          sample();
        },
      },
    }) as Store;
    const service = summaryService(sampled);
    collect();
    const baseline = process.memoryUsage().heapUsed;

    service.summary({ range: "all" });

    expect(read).toBe(SEED_ROWS);
    expect(peak - baseline).toBeLessThan(30 * 1_048_576);
  }, 300_000);

  it("totals every range exactly as the implementation that held all rows did", () => {
    const service = summaryService(store);

    const summaries: UsageSummary[] = RANGES.map((range) => service.summary({ range }));
    const digest = createHash("sha256").update(JSON.stringify(summaries)).digest("hex");

    expect(digest).toBe(RECORDED_DIGEST);
  }, 300_000);
});
