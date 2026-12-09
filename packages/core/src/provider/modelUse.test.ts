import { describe, expect, it } from "vitest";

import {
  MAX_FAVORITE_MODELS,
  MAX_RECENT_MODELS,
  frecencyScore,
  isFavoriteModel,
  rankRecentModels,
  recordModelUse,
  toggleFavoriteModel,
  type ModelUse,
  type RecentModel,
} from "./modelUse.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

describe("frecencyScore", () => {
  it("weights a use within the hour four times, the day twice, the week by half, older by a quarter", () => {
    expect(frecencyScore({ uses: 2, lastUsedAt: minutesAgo(30) }, NOW)).toBe(8);
    expect(frecencyScore({ uses: 2, lastUsedAt: minutesAgo(60 * 5) }, NOW)).toBe(4);
    expect(frecencyScore({ uses: 2, lastUsedAt: minutesAgo(60 * 24 * 3) }, NOW)).toBe(1);
    expect(frecencyScore({ uses: 2, lastUsedAt: minutesAgo(60 * 24 * 30) }, NOW)).toBe(0.5);
  });

  it("counts an unreadable time as old", () => {
    expect(frecencyScore({ uses: 4, lastUsedAt: "not a time" }, NOW)).toBe(1);
  });
});

describe("recordModelUse", () => {
  it("starts a model at one use and counts each later use", () => {
    const once = recordModelUse([], { profileId: "claude", model: "opus" }, minutesAgo(10));
    expect(once).toEqual([
      { profileId: "claude", model: "opus", lastUsedAt: minutesAgo(10), uses: 1 },
    ]);
    const twice = recordModelUse(once, { profileId: "claude", model: "opus" }, minutesAgo(1));
    expect(twice).toEqual([
      { profileId: "claude", model: "opus", lastUsedAt: minutesAgo(1), uses: 2 },
    ]);
  });

  it("keeps the same model on two profiles apart", () => {
    const first = recordModelUse([], { profileId: "claude", model: "shared" }, minutesAgo(5));
    const both = recordModelUse(first, { profileId: "opencode", model: "shared" }, minutesAgo(1));
    expect(both).toHaveLength(2);
  });

  it("puts a model used lately ahead of one used once long ago", () => {
    const old: RecentModel = {
      profileId: "codex",
      model: "old",
      lastUsedAt: minutesAgo(60 * 24 * 40),
      uses: 1,
    };
    const next = recordModelUse([old], { profileId: "claude", model: "new" }, minutesAgo(1));
    expect(next.map((entry) => entry.model)).toEqual(["new", "old"]);
  });

  it("drops the lowest-ranked model once the list is full", () => {
    let recents: RecentModel[] = [];
    for (let index = 0; index < MAX_RECENT_MODELS + 5; index += 1) {
      recents = recordModelUse(
        recents,
        { profileId: "opencode", model: `m${index}` },
        minutesAgo(MAX_RECENT_MODELS + 5 - index),
      );
    }
    expect(recents).toHaveLength(MAX_RECENT_MODELS);
    expect(recents.some((entry) => entry.model === "m0")).toBe(false);
    expect(recents[0]?.model).toBe(`m${MAX_RECENT_MODELS + 4}`);
  });

  it("stops counting at 999 uses", () => {
    const start: RecentModel = {
      profileId: "claude",
      model: "opus",
      lastUsedAt: minutesAgo(1),
      uses: 999,
    };
    const next = recordModelUse([start], { profileId: "claude", model: "opus" }, minutesAgo(0));
    expect(next[0]?.uses).toBe(999);
  });
});

describe("rankRecentModels", () => {
  it("lets the later use win a tie", () => {
    const earlier: RecentModel = {
      profileId: "a",
      model: "x",
      lastUsedAt: minutesAgo(50),
      uses: 1,
    };
    const later: RecentModel = { profileId: "a", model: "y", lastUsedAt: minutesAgo(40), uses: 1 };
    expect(rankRecentModels([earlier, later], NOW).map((entry) => entry.model)).toEqual(["y", "x"]);
  });
});

describe("toggleFavoriteModel", () => {
  it("stars a model, then unstars it", () => {
    const starred = toggleFavoriteModel([], { profileId: "claude", model: "opus" });
    expect(isFavoriteModel(starred, { profileId: "claude", model: "opus" })).toBe(true);
    expect(toggleFavoriteModel(starred, { profileId: "claude", model: "opus" })).toEqual([]);
  });

  it("does not star a model for a different profile by accident", () => {
    const starred = toggleFavoriteModel([], { profileId: "claude", model: "opus" });
    expect(isFavoriteModel(starred, { profileId: "opencode", model: "opus" })).toBe(false);
  });

  it("drops the oldest star once the list is full", () => {
    let stars: ModelUse[] = [];
    for (let index = 0; index < MAX_FAVORITE_MODELS + 1; index += 1) {
      stars = toggleFavoriteModel(stars, { profileId: "opencode", model: `m${index}` });
    }
    expect(stars).toHaveLength(MAX_FAVORITE_MODELS);
    expect(isFavoriteModel(stars, { profileId: "opencode", model: "m0" })).toBe(false);
    expect(
      isFavoriteModel(stars, { profileId: "opencode", model: `m${MAX_FAVORITE_MODELS}` }),
    ).toBe(true);
  });
});
