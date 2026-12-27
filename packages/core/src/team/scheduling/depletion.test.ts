import { describe, expect, it } from "vitest";

import {
  CAPABILITIES,
  CLAUDE,
  CODEX,
  NOW,
  OPUS,
  profile,
  routingContext,
  SOL,
  usage,
  usageUntil,
} from "../team.fixtures.js";
import { allPrefsDepleted, reopening, whenStaffed } from "./depletion.js";

describe("allPrefsDepleted", () => {
  it("returns true when every pref is exhausted or disabled", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
      ],
      quota: { [CODEX]: usage(CODEX, 100) },
    });
    expect(allPrefsDepleted([OPUS, SOL], ctx)).toBe(true);
  });

  it("returns false when a pref is only busy", () => {
    const ctx = routingContext({
      quota: { [CLAUDE]: usage(CLAUDE, 100) },
      activeSessions: { [CODEX]: 2 },
    });
    expect(allPrefsDepleted([OPUS, SOL], ctx)).toBe(false);
  });

  it("returns true for an empty list", () => {
    expect(allPrefsDepleted([], routingContext())).toBe(true);
  });
});

const HOUR = 3_600_000;

describe("reopening", () => {
  it("names the account that opens first, once its last window in the way has started again", () => {
    const ctx = routingContext({
      quota: {
        [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: 1 }, { used: 95, hours: 30 }),
        [CODEX]: usageUntil(CODEX, { used: 92, hours: 4 }, { used: 40, hours: 100 }),
      },
    });
    expect(reopening([OPUS, SOL], ctx)).toEqual({
      kind: "opens",
      profileId: CODEX,
      at: NOW + 4 * HOUR,
      canStartAnyway: true,
    });
  });

  it("says that the owner cannot pass a limit of the provider itself", () => {
    const ctx = routingContext({
      quota: { [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: 2 }) },
    });
    expect(reopening([OPUS], ctx)).toMatchObject({ kind: "opens", canStartAnyway: false });
  });

  it("does not know when a window in the way has no reset time", () => {
    const quota = {
      [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: 2 }, { used: 100, hours: null }),
    };
    expect(reopening([OPUS], routingContext({ quota }))).toEqual({ kind: "unknown" });
  });

  it("is open once the reset has passed, although the reading still says full", () => {
    const quota = { [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: -5 / 60 }) };
    expect(reopening([OPUS], routingContext({ quota }))).toEqual({ kind: "open" });
  });

  it("counts a limit that a turn ran into, for the model that ran into it", () => {
    const limits = [{ profileId: CLAUDE, model: OPUS.model, until: NOW + HOUR }];
    const ctx = routingContext({ limits });
    expect(reopening([OPUS], ctx)).toMatchObject({ at: NOW + HOUR, canStartAnyway: false });
    expect(reopening([{ ...OPUS, model: "another" }], ctx)).toEqual({ kind: "open" });
  });
});

describe("whenStaffed", () => {
  it("waits for as many accounts as the sessions need", () => {
    const one = { maxConcurrentSessions: 1 };
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", one), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex", one), capabilities: CAPABILITIES },
      ],
      quota: {
        [CLAUDE]: usageUntil(CLAUDE, { used: 100, hours: 1 }),
        [CODEX]: usageUntil(CODEX, { used: 100, hours: 3 }),
      },
    });
    expect(whenStaffed([OPUS, SOL], ctx, 1)).toMatchObject({ profileId: CLAUDE });
    expect(whenStaffed([OPUS, SOL], ctx, 2)).toMatchObject({
      profileId: CODEX,
      at: NOW + 3 * HOUR,
    });
    expect(whenStaffed([OPUS, SOL], ctx, 3)).toEqual({ kind: "unknown" });
  });
});
