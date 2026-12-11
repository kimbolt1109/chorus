import { describe, expect, it } from "vitest";

import {
  isQuotaReadDue,
  QUOTA_IDLE_READ_MS,
  QUOTA_SETTLE_SLACK_MS,
  type QuotaReadFacts,
} from "./quotaWindows.js";

const READ_AT = 1_000_000;

function facts(overrides: Partial<QuotaReadFacts> = {}): QuotaReadFacts {
  return { lastReadAtMs: READ_AT, turnSettledAtMs: null, resetsAtMs: [], ...overrides };
}

describe("isQuotaReadDue", () => {
  it("is due when the tool was never read", () => {
    expect(isQuotaReadDue(facts({ lastReadAtMs: null }), READ_AT)).toBe(true);
  });

  it("is not due one millisecond before the idle interval, and due at it", () => {
    expect(isQuotaReadDue(facts(), READ_AT + QUOTA_IDLE_READ_MS - 1)).toBe(false);
    expect(isQuotaReadDue(facts(), READ_AT + QUOTA_IDLE_READ_MS)).toBe(true);
  });

  it("is not due for a turn settled within the slack, and due one millisecond past it", () => {
    expect(
      isQuotaReadDue(
        facts({ turnSettledAtMs: READ_AT + QUOTA_SETTLE_SLACK_MS }),
        READ_AT + QUOTA_SETTLE_SLACK_MS,
      ),
    ).toBe(false);
    expect(
      isQuotaReadDue(
        facts({ turnSettledAtMs: READ_AT + QUOTA_SETTLE_SLACK_MS + 1 }),
        READ_AT + QUOTA_SETTLE_SLACK_MS + 1,
      ),
    ).toBe(true);
  });

  it("is due once a reset after the read has passed, not at the read's own time or before it", () => {
    expect(isQuotaReadDue(facts({ resetsAtMs: [READ_AT] }), READ_AT)).toBe(false);
    expect(isQuotaReadDue(facts({ resetsAtMs: [READ_AT + 1] }), READ_AT + 1)).toBe(true);
    expect(isQuotaReadDue(facts({ resetsAtMs: [READ_AT + 60_000] }), READ_AT + 59_999)).toBe(false);
  });
});
