import type { ProviderEntry, Timer, TimerTarget } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { HOUR, MINUTE } from "./timeWords";
import {
  describeOutcome,
  describeRecipients,
  describeTimer,
  deliveryRows,
  groupTargets,
  groupTimers,
  limitChoices,
  limitSub,
  limitTitle,
  nextScheduled,
  ringProgress,
  ringTone,
  timerWhen,
} from "./timersModel";

const NOW = new Date(2026, 11, 9, 12, 32, 0).getTime();
const iso = (offset: number) => new Date(NOW + offset).toISOString();

function timer(overrides: Partial<Timer> & Pick<Timer, "id">): Timer {
  return {
    message: "continue",
    targets: ["thread:t1"],
    trigger: { type: "at", time: "17:45" },
    state: "scheduled",
    fireAt: iso(HOUR),
    createdAt: iso(-HOUR),
    deliveredAt: null,
    deliveries: [],
    error: null,
    ...overrides,
  };
}

function target(overrides: Partial<TimerTarget> & Pick<TimerTarget, "handle">): TimerTarget {
  return {
    kind: "thread",
    title: "Fix rounding in ledger export",
    project: "uriel",
    detail: null,
    connected: true,
    isCurrent: false,
    ...overrides,
  };
}

const TARGETS: TimerTarget[] = [
  target({ handle: "thread:t1" }),
  target({ handle: "team:r1", kind: "team", title: "Resume and backpressure" }),
  target({ handle: "chorus_terminal:a", kind: "chorus_terminal", title: "Terminal 1" }),
  target({
    handle: "orca_terminal:b",
    kind: "orca_terminal",
    title: "feat/export",
    project: "Orca",
  }),
  target({ handle: "console:c", kind: "console", title: "docs", project: null, connected: false }),
];

function provider(
  overrides: Partial<ProviderEntry["profile"]> = {},
  windows = true,
): ProviderEntry {
  return {
    profile: {
      id: "claude",
      label: "Claude",
      kind: "claude",
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
      ...overrides,
    },
    capabilities: {} as ProviderEntry["capabilities"],
    status: null,
    quota: windows
      ? {
          profileId: "claude",
          readAt: iso(0),
          source: "cli-call",
          windows: [
            {
              id: "w1",
              label: "5h window",
              usedPercent: 62,
              resetsAt: iso(HOUR + 48 * MINUTE),
              pool: null,
            },
            { id: "w2", label: "Weekly", usedPercent: 31, resetsAt: iso(30 * HOUR), pool: null },
          ],
        }
      : null,
  };
}

describe("groupTimers", () => {
  it("splits timers into upcoming, needs a look and history, each in its order", () => {
    const groups = groupTimers([
      timer({ id: "late", fireAt: iso(3 * HOUR) }),
      timer({ id: "soon", fireAt: iso(10 * MINUTE) }),
      timer({ id: "unknown", fireAt: null }),
      timer({ id: "old-fail", state: "failed", fireAt: iso(-5 * HOUR), deliveredAt: null }),
      timer({ id: "new-partial", state: "partial", fireAt: iso(-HOUR), deliveredAt: iso(-HOUR) }),
      timer({ id: "sent", state: "sent", deliveredAt: iso(-2 * HOUR) }),
      timer({ id: "cancelled", state: "cancelled", fireAt: iso(-3 * HOUR) }),
    ]);
    expect(groups.upcoming.map((entry) => entry.id)).toEqual(["soon", "late", "unknown"]);
    expect(groups.needsLook.map((entry) => entry.id)).toEqual(["new-partial", "old-fail"]);
    expect(groups.history.map((entry) => entry.id)).toEqual(["sent", "cancelled"]);
  });

  it("keeps only the newest twenty history entries", () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      timer({ id: `h${index}`, state: "sent", deliveredAt: iso(-index * MINUTE) }),
    );
    const { history } = groupTimers(many);
    expect(history).toHaveLength(20);
    expect(history[0]?.id).toBe("h0");
  });
});

describe("nextScheduled", () => {
  it("returns the soonest scheduled timer that has a fire time", () => {
    const next = nextScheduled([
      timer({ id: "none", fireAt: null }),
      timer({ id: "later", fireAt: iso(2 * HOUR) }),
      timer({ id: "soon", fireAt: iso(5 * MINUTE) }),
      timer({ id: "done", state: "sent", fireAt: iso(MINUTE) }),
    ]);
    expect(next?.id).toBe("soon");
    expect(nextScheduled([])).toBeNull();
  });
});

describe("timerWhen", () => {
  it("counts down when the timer is near", () => {
    expect(timerWhen(timer({ id: "a", fireAt: iso(25 * MINUTE) }), NOW)).toBe("in 25m");
    expect(timerWhen(timer({ id: "a", fireAt: iso(HOUR + 48 * MINUTE) }), NOW)).toBe("in 1h 48m");
  });

  it("shows the clock when the timer is far away, and a placeholder without a time", () => {
    const tomorrow = new Date(2026, 11, 10, 3, 0, 0).toISOString();
    expect(timerWhen(timer({ id: "a", fireAt: tomorrow }), NOW)).toBe("03:00");
    expect(timerWhen(timer({ id: "a", fireAt: null }), NOW)).toBe("Waiting");
    expect(timerWhen(timer({ id: "a", fireAt: iso(-1_000) }), NOW)).toBe("Due now");
  });

  it("shows when a settled timer went out", () => {
    const sent = timer({
      id: "a",
      state: "sent",
      deliveredAt: new Date(2026, 11, 9, 11, 58).toISOString(),
    });
    expect(timerWhen(sent, NOW)).toBe("11:58");
  });
});

describe("ringProgress and ringTone", () => {
  it("is the share of the wait that has passed", () => {
    const half = timer({ id: "a", createdAt: iso(-HOUR), fireAt: iso(HOUR) });
    expect(ringProgress(half, NOW)).toBeCloseTo(0.5);
    expect(ringProgress(timer({ id: "a", createdAt: iso(HOUR), fireAt: iso(2 * HOUR) }), NOW)).toBe(
      0,
    );
    expect(
      ringProgress(timer({ id: "a", createdAt: iso(-2 * HOUR), fireAt: iso(-HOUR) }), NOW),
    ).toBe(1);
  });

  it("is empty for a timer that is not waiting or has no fire time", () => {
    expect(ringProgress(timer({ id: "a", fireAt: null }), NOW)).toBe(0);
    expect(ringProgress(timer({ id: "a", state: "sent" }), NOW)).toBe(0);
  });

  it("maps each state to a tone", () => {
    expect(
      (["scheduled", "sent", "partial", "failed", "cancelled"] as const).map((state) =>
        ringTone(timer({ id: "a", state })),
      ),
    ).toEqual(["scheduled", "ok", "warn", "bad", "off"]);
  });
});

describe("describeRecipients", () => {
  it("names a single target, and the team chat for a team run", () => {
    expect(describeRecipients(["thread:t1"], TARGETS).full).toBe("Fix rounding in ledger export");
    expect(describeRecipients(["team:r1"], TARGETS).full).toBe(
      "the team chat of Resume and backpressure",
    );
  });

  it("puts a terminal's project after its name", () => {
    expect(describeRecipients(["orca_terminal:b"], TARGETS).short).toBe("feat/export in Orca");
  });

  it("counts several targets and lists them", () => {
    const two = describeRecipients(["chorus_terminal:a", "orca_terminal:b"], TARGETS);
    expect(two.short).toBe("2 terminals");
    expect(two.full).toBe("2 terminals: Terminal 1 in uriel and feat/export in Orca");
    expect(describeRecipients(["thread:t1", "team:r1"], TARGETS).short).toBe("2 targets");
  });

  it("falls back to the handle for a target that is gone", () => {
    expect(describeRecipients(["chorus_terminal:gone"], TARGETS).short).toBe("gone");
  });

  it("calls a console that is gone by its process number, not the bare number", () => {
    expect(describeRecipients(["universal:23692"], TARGETS).short).toBe("console 23692");
  });
});

describe("describeTimer", () => {
  it("describes a limit reset with the profile and the reset time", () => {
    const entry = provider();
    const text = describeTimer(
      timer({
        id: "a",
        trigger: { type: "limit_reset", profileId: "claude" },
        fireAt: new Date(2026, 11, 9, 14, 20).toISOString(),
      }),
      TARGETS,
      [entry],
      NOW,
    );
    expect(text).toBe("To Fix rounding in ledger export, when Claude's limit resets at 14:20");
  });

  it("says so when a limit's reset time is not known yet", () => {
    const text = describeTimer(
      timer({ id: "a", trigger: { type: "limit_reset", profileId: "claude" }, fireAt: null }),
      TARGETS,
      [provider()],
      NOW,
    );
    expect(text).toContain("when Claude's limit resets (time not known yet)");
  });

  it("describes a delay with its length and the time it ends", () => {
    const text = describeTimer(
      timer({
        id: "a",
        targets: ["team:r1"],
        trigger: { type: "in", delayMs: 50 * MINUTE },
        fireAt: new Date(2026, 11, 9, 12, 57).toISOString(),
      }),
      TARGETS,
      [],
      NOW,
    );
    expect(text).toBe(
      "To the team chat of Resume and backpressure, after a 50-minute delay, at 12:57",
    );
  });

  it("leads with the day when the timer fires on another day", () => {
    const text = describeTimer(
      timer({
        id: "a",
        targets: ["chorus_terminal:a", "orca_terminal:b"],
        fireAt: new Date(2026, 11, 10, 3, 0).toISOString(),
      }),
      TARGETS,
      [],
      NOW,
    );
    expect(text).toBe("Tomorrow, to 2 terminals: Terminal 1 in uriel and feat/export in Orca");
  });
});

describe("describeOutcome", () => {
  it("says where a sent timer went and what a cancelled one was for", () => {
    expect(describeOutcome(timer({ id: "a", state: "sent" }), TARGETS)).toBe(
      "Sent to Fix rounding in ledger export",
    );
    expect(
      describeOutcome(timer({ id: "a", state: "cancelled", targets: ["console:c"] }), TARGETS),
    ).toBe("Cancelled before it was due, for docs");
  });
});

describe("deliveryRows", () => {
  const partial = timer({
    id: "p",
    state: "partial",
    targets: ["orca_terminal:b", "chorus_terminal:a"],
    deliveredAt: new Date(2026, 11, 9, 11, 58).toISOString(),
    deliveries: [
      { handle: "orca_terminal:b", status: "sent", error: null },
      { handle: "chorus_terminal:a", status: "failed", error: "The terminal was closed" },
    ],
  });

  it("gives each target its result, the time for a sent one and the reason for a failed one", () => {
    expect(deliveryRows(partial, TARGETS)).toEqual([
      {
        handle: "orca_terminal:b",
        label: "feat/export in Orca",
        status: "sent",
        note: "11:58",
        canFocus: true,
      },
      {
        handle: "chorus_terminal:a",
        label: "Terminal 1 in uriel",
        status: "failed",
        note: "The terminal was closed",
        canFocus: false,
      },
    ]);
  });

  it("marks every target failed with the timer's error when no delivery was recorded", () => {
    const failed = timer({
      id: "f",
      state: "failed",
      targets: ["console:c"],
      error: "Not connected",
    });
    expect(deliveryRows(failed, TARGETS)).toEqual([
      {
        handle: "console:c",
        label: "docs",
        status: "failed",
        note: "Not connected",
        canFocus: false,
      },
    ]);
  });
});

describe("groupTargets", () => {
  it("orders groups by kind and leaves out empty ones", () => {
    expect(groupTargets(TARGETS).map((group) => group.label)).toEqual([
      "Threads",
      "Team runs",
      "Uriel terminals",
      "Orca terminals",
      "Other consoles",
    ]);
    expect(groupTargets([TARGETS[0] as TimerTarget]).map((group) => group.kind)).toEqual([
      "thread",
    ]);
  });
});

describe("limitChoices", () => {
  it("uses the busiest window, as the server does", () => {
    const [choice] = limitChoices([provider()], NOW);
    expect(choice?.windowLabel).toBe("5h window");
    expect(choice?.resetAt).toBe(NOW + HOUR + 48 * MINUTE);
    expect(limitTitle(choice as NonNullable<typeof choice>)).toBe("Claude, 5h window");
    expect(limitSub(choice as NonNullable<typeof choice>, NOW)).toBe("Resets at 14:20, in 1h 48m");
  });

  it("skips disabled profiles and reports a missing reset time", () => {
    const choices = limitChoices(
      [provider({ enabled: false }), provider({ id: "codex", label: "Codex" }, false)],
      NOW,
    );
    expect(choices).toHaveLength(1);
    expect(choices[0]?.resetAt).toBeNull();
    expect(limitSub(choices[0] as NonNullable<(typeof choices)[number]>, NOW)).toBe(
      "No reset time reported yet",
    );
  });

  it("names the day for a reset that is not today", () => {
    const [choice] = limitChoices([provider()], NOW);
    const tomorrow = {
      ...(choice as NonNullable<typeof choice>),
      resetAt: new Date(2026, 11, 10, 9, 0).getTime(),
    };
    expect(limitSub(tomorrow, NOW)).toBe("Resets tomorrow at 09:00");
  });
});
