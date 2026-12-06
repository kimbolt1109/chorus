import { afterEach, expect, it, vi } from "vitest";

import { quotaReset, relativeAge } from "./activityTime";

afterEach(() => vi.restoreAllMocks());

it("changes from seconds to minutes at the sixty-second boundary", () => {
  const then = "2026-12-05T00:00:00.000Z";
  expect(relativeAge(then, Date.parse(then) + 59_999)).toBe("59s");
  expect(relativeAge(then, Date.parse(then) + 60_000)).toBe("1m");
});

it("shows reset due when the quota window expires", () => {
  const reset = "2026-12-05T00:00:00.000Z";
  expect(quotaReset(reset, Date.parse(reset) - 1)).toBe("resets in 1m");
  expect(quotaReset(reset, Date.parse(reset))).toBe("reset due");
  expect(quotaReset(reset, Date.parse(reset) + 1_000)).toBe("reset due");
  expect(quotaReset(null, Date.parse(reset))).toBeUndefined();
});

it.each([
  ["ko-KR-u-hc-h12", "2026-12-07T08:36:00.000Z", "resets Mon 5:36 PM"],
  ["ko-KR-u-hc-h23", "2026-12-07T00:00:00.000Z", "resets Mon 09:00"],
])(
  "formats an English weekday while respecting the %s hour cycle and time zone",
  (locale, reset, message) => {
    const DateTimeFormat = Intl.DateTimeFormat;
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
      return new DateTimeFormat(locales ?? locale, {
        ...options,
        timeZone: options?.timeZone ?? "Asia/Seoul",
      });
    });
    expect(quotaReset(reset, Date.parse("2026-12-05T00:00:00.000Z"))).toBe(message);
  },
);
