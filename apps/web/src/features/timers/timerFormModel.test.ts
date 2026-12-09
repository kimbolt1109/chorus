import type { TimerTarget } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  buildDraft,
  defaultClock,
  defaultFormValues,
  delayMsOf,
  nextClockTime,
  normalizeClock,
  scheduleSummary,
  triggerHint,
  type TimerFormValues,
} from "./timerFormModel";
import { HOUR, MINUTE } from "./timeWords";

const NOW = new Date(2026, 11, 9, 12, 32, 0).getTime();

function values(overrides: Partial<TimerFormValues> = {}): TimerFormValues {
  return {
    message: "pnpm test ledger",
    trigger: "at",
    time: "17:45",
    delay: "25",
    unit: "minutes",
    profileId: null,
    targets: ["chorus_terminal:a"],
    ...overrides,
  };
}

const TARGETS: TimerTarget[] = [
  {
    handle: "chorus_terminal:a",
    kind: "chorus_terminal",
    title: "Terminal 1",
    project: "uriel",
    detail: null,
    connected: true,
    isCurrent: false,
  },
  {
    handle: "orca_terminal:b",
    kind: "orca_terminal",
    title: "feat/export",
    project: "Orca",
    detail: null,
    connected: true,
    isCurrent: false,
  },
];

describe("normalizeClock", () => {
  it("accepts the common ways to type a 24-hour time", () => {
    expect(normalizeClock("17:45")).toBe("17:45");
    expect(normalizeClock("9:05")).toBe("09:05");
    expect(normalizeClock("1745")).toBe("17:45");
    expect(normalizeClock(" 945 ")).toBe("09:45");
  });

  it("rejects what is not a clock time", () => {
    expect(normalizeClock("24:00")).toBeNull();
    expect(normalizeClock("12:60")).toBeNull();
    expect(normalizeClock("noon")).toBeNull();
    expect(normalizeClock("")).toBeNull();
  });
});

describe("nextClockTime", () => {
  it("is today when the time is still ahead and tomorrow once it has passed", () => {
    expect(nextClockTime("17:45", NOW)).toBe(new Date(2026, 11, 9, 17, 45).getTime());
    expect(nextClockTime("03:00", NOW)).toBe(new Date(2026, 11, 10, 3, 0).getTime());
    expect(nextClockTime("12:32", NOW)).toBe(new Date(2026, 11, 10, 12, 32).getTime());
  });
});

describe("delayMsOf", () => {
  it("reads whole numbers of minutes or hours", () => {
    expect(delayMsOf("25", "minutes")).toBe(25 * MINUTE);
    expect(delayMsOf("2", "hours")).toBe(2 * HOUR);
  });

  it("rejects zero, fractions and text", () => {
    expect(delayMsOf("0", "minutes")).toBeNull();
    expect(delayMsOf("1.5", "hours")).toBeNull();
    expect(delayMsOf("soon", "minutes")).toBeNull();
  });
});

describe("defaultClock", () => {
  it("is half an hour ahead on a five-minute mark", () => {
    expect(defaultClock(NOW)).toBe("13:05");
    expect(defaultFormValues(NOW).time).toBe("13:05");
  });
});

describe("buildDraft", () => {
  it("builds a clock-time draft with the trimmed message", () => {
    expect(buildDraft(values({ message: "  pnpm test ledger \n", time: "9:05" }))).toEqual({
      ok: true,
      draft: {
        message: "pnpm test ledger",
        targets: ["chorus_terminal:a"],
        trigger: { type: "at", time: "09:05" },
      },
    });
  });

  it("builds a delay draft in milliseconds", () => {
    const result = buildDraft(values({ trigger: "in", delay: "2", unit: "hours" }));
    expect(result).toMatchObject({
      ok: true,
      draft: { trigger: { type: "in", delayMs: 2 * HOUR } },
    });
  });

  it("builds a limit-reset draft for the chosen profile", () => {
    const result = buildDraft(values({ trigger: "reset", profileId: "claude" }));
    expect(result).toMatchObject({
      ok: true,
      draft: { trigger: { type: "limit_reset", profileId: "claude" } },
    });
  });

  it("explains what is missing", () => {
    expect(buildDraft(values({ message: "   " }))).toEqual({
      ok: false,
      reason: "Write the message to send.",
    });
    expect(buildDraft(values({ targets: [] }))).toEqual({
      ok: false,
      reason: "Choose where to send it.",
    });
    expect(buildDraft(values({ time: "25:00" }))).toMatchObject({ ok: false });
    expect(
      buildDraft(values({ trigger: "in", delay: "8", unit: "hours", targets: ["a"] })),
    ).toMatchObject({
      ok: true,
    });
    expect(buildDraft(values({ trigger: "in", delay: "169", unit: "hours" }))).toEqual({
      ok: false,
      reason: "A delay can be up to 7 days.",
    });
    expect(buildDraft(values({ trigger: "reset", profileId: null }))).toEqual({
      ok: false,
      reason: "Choose which limit to wait for.",
    });
  });
});

describe("triggerHint and scheduleSummary", () => {
  it("says when a clock time sends, and that a past time means tomorrow", () => {
    expect(triggerHint(values(), NOW)).toBe(
      "Sends today at 17:45. A time already past means tomorrow.",
    );
    expect(triggerHint(values({ time: "03:00" }), NOW)).toBe(
      "Sends tomorrow at 03:00. A time already past means tomorrow.",
    );
  });

  it("says when a delay ends", () => {
    expect(triggerHint(values({ trigger: "in" }), NOW)).toBe(
      "Sends at 12:57. A delay can be up to 7 days.",
    );
  });

  it("has no hint for a limit reset", () => {
    expect(triggerHint(values({ trigger: "reset" }), NOW)).toBeNull();
  });

  it("summarises the schedule with its recipients", () => {
    expect(
      scheduleSummary(
        values({ targets: ["chorus_terminal:a", "orca_terminal:b"] }),
        TARGETS,
        [],
        NOW,
      ),
    ).toBe("Sends today at 17:45 to 2 terminals.");
    expect(scheduleSummary(values({ trigger: "in" }), TARGETS, [], NOW)).toBe(
      "Sends at 12:57 to Terminal 1 in uriel.",
    );
    expect(scheduleSummary(values({ targets: [] }), TARGETS, [], NOW)).toBe(
      "Choose where to send it.",
    );
  });
});
