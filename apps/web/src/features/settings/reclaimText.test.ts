import type { ReclaimResult } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { reclaimText } from "./reclaimText";

const RESULT: ReclaimResult = {
  dryRun: true,
  prunedEvents: 12,
  prunedUsageRecords: 3,
  beforeBytes: 4 * 1024 * 1024,
  afterBytes: 3 * 1024 * 1024,
  reclaimedBytes: 1024 * 1024,
};

describe("reclaimText", () => {
  it("says what a dry run found, uploads included", () => {
    expect(reclaimText(RESULT)).toBe("12 events and 3 usage rows can be pruned, about 1.0 MB.");
    expect(
      reclaimText({ ...RESULT, unusedAttachments: 2, unusedAttachmentBytes: 5 * 1024 * 1024 }),
    ).toBe(
      "12 events and 3 usage rows can be pruned, about 1.0 MB. 2 unused uploads can be deleted, 5.0 MB.",
    );
  });

  it("says what a reclaim freed", () => {
    const freed = { ...RESULT, dryRun: false };
    expect(reclaimText(freed)).toBe("1.0 MB freed; the database is now 3.0 MB.");
    expect(
      reclaimText({ ...freed, unusedAttachments: 1, unusedAttachmentBytes: 5 * 1024 * 1024 }),
    ).toBe("1.0 MB freed; the database is now 3.0 MB. 1 unused upload deleted, 5.0 MB.");
  });
});
