import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClaudeStatsCacheReader, parseClaudeStatsCache } from "./claudeStatsCacheReader.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-claude-stats-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function statsCache(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 5,
    lastComputedDate: "2026-12-08",
    dailyActivity: [{ date: "2026-12-08", messageCount: 3 }],
    dailyModelTokens: [
      { date: "2026-12-07", tokensByModel: { "claude-a": 1000, "claude-b": 50 } },
      { date: "2026-09-23", tokensByModel: { "claude-a": 400 } },
    ],
    dailyModelTokensVersion: 5,
    modelUsage: {
      "claude-a": {
        inputTokens: 10,
        outputTokens: 20,
        cacheReadInputTokens: 300,
        cacheCreationInputTokens: 40,
        webSearchRequests: 0,
        costUSD: 0,
      },
      "claude-b": {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadInputTokens: 3,
        cacheCreationInputTokens: 4,
      },
    },
    totalSessions: 9,
    firstSessionDate: "2026-05-19T14:12:51.528Z",
    ...overrides,
  });
}

const reader = () => new ClaudeStatsCacheReader({ configDir: dir });

describe("parseClaudeStatsCache", () => {
  it("reads the totals, the days in date order and the first session", () => {
    expect(parseClaudeStatsCache(statsCache())).toEqual({
      computedThrough: "2026-12-08",
      byModel: {
        "claude-a": { input: 10, output: 20, cacheRead: 300, cacheWrite: 40 },
        "claude-b": { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      },
      daily: [
        { date: "2026-09-23", byModel: { "claude-a": 400 } },
        { date: "2026-12-07", byModel: { "claude-a": 1000, "claude-b": 50 } },
      ],
      firstSessionDate: "2026-05-19T14:12:51.528Z",
      totalSessions: 9,
    });
  });

  it("reads the session count, and a fraction as a whole count", () => {
    expect(parseClaudeStatsCache(statsCache({ totalSessions: 149 }))?.totalSessions).toBe(149);
    expect(parseClaudeStatsCache(statsCache({ totalSessions: 0 }))?.totalSessions).toBe(0);
    expect(parseClaudeStatsCache(statsCache({ totalSessions: 41.6 }))?.totalSessions).toBe(42);
  });

  it("reads a missing, negative or non-number session count as null, not zero", () => {
    for (const totalSessions of [undefined, null, -3, "149", Number.NaN, {}, [149]]) {
      expect(parseClaudeStatsCache(statsCache({ totalSessions }))?.totalSessions).toBeNull();
    }
  });

  it("returns null for text that is not JSON", () => {
    expect(parseClaudeStatsCache("{ not json")).toBeNull();
    expect(parseClaudeStatsCache("")).toBeNull();
  });

  it.each([["null"], ["[]"], ["42"], ['"text"']])("returns null for the JSON value %s", (text) => {
    expect(parseClaudeStatsCache(text)).toBeNull();
  });

  it("returns null for a layout version it was not checked against", () => {
    expect(parseClaudeStatsCache(statsCache({ version: 4 }))).toBeNull();
    expect(parseClaudeStatsCache(statsCache({ version: 6 }))).toBeNull();
    expect(parseClaudeStatsCache(statsCache({ version: "5" }))).toBeNull();
  });

  it("returns null without a usable last day, because the boundary would be unknown", () => {
    expect(parseClaudeStatsCache(statsCache({ lastComputedDate: undefined }))).toBeNull();
    expect(parseClaudeStatsCache(statsCache({ lastComputedDate: "yesterday" }))).toBeNull();
    expect(parseClaudeStatsCache(statsCache({ lastComputedDate: 20261208 }))).toBeNull();
  });

  it("reads a missing or unreadable model table as no totals", () => {
    expect(parseClaudeStatsCache(statsCache({ modelUsage: undefined }))?.byModel).toEqual({});
    expect(parseClaudeStatsCache(statsCache({ modelUsage: "none" }))?.byModel).toEqual({});
  });

  it("reads a missing, negative or text count as zero and a fraction as a whole count", () => {
    const parsed = parseClaudeStatsCache(
      statsCache({
        modelUsage: {
          "claude-a": { inputTokens: 5, outputTokens: "many", cacheReadInputTokens: -3 },
          "claude-b": { inputTokens: 7.6 },
          "claude-c": "broken",
          "claude-d": { inputTokens: 0 },
        },
      }),
    );

    expect(parsed?.byModel).toEqual({
      "claude-a": { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 },
      "claude-b": { input: 8, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it("skips a day entry that has no usable date and tolerates bad counts in a good one", () => {
    const parsed = parseClaudeStatsCache(
      statsCache({
        dailyModelTokens: [
          { date: "2026-12-01", tokensByModel: { "claude-a": 5, "claude-b": "lots" } },
          { date: "December", tokensByModel: { "claude-a": 99 } },
          { tokensByModel: { "claude-a": 99 } },
          "not a day",
          { date: "2026-12-02" },
        ],
      }),
    );

    expect(parsed?.daily).toEqual([
      { date: "2026-12-01", byModel: { "claude-a": 5, "claude-b": 0 } },
      { date: "2026-12-02", byModel: {} },
    ]);
  });

  it("gives no daily totals when they come from a layout it does not know", () => {
    expect(parseClaudeStatsCache(statsCache({ dailyModelTokensVersion: 4 }))?.daily).toEqual([]);
    expect(
      parseClaudeStatsCache(statsCache({ dailyModelTokensVersion: undefined }))?.daily,
    ).toEqual([]);
    // The lifetime counts do not depend on the daily layout.
    expect(
      Object.keys(parseClaudeStatsCache(statsCache({ dailyModelTokensVersion: 4 }))?.byModel ?? {}),
    ).toEqual(["claude-a", "claude-b"]);
  });

  it("reads a missing or unparseable first session as null", () => {
    expect(
      parseClaudeStatsCache(statsCache({ firstSessionDate: undefined }))?.firstSessionDate,
    ).toBeNull();
    expect(
      parseClaudeStatsCache(statsCache({ firstSessionDate: "long ago" }))?.firstSessionDate,
    ).toBeNull();
  });

  it("reads a file with only the version and the last day", () => {
    expect(
      parseClaudeStatsCache(JSON.stringify({ version: 5, lastComputedDate: "2026-12-08" })),
    ).toEqual({
      computedThrough: "2026-12-08",
      byModel: {},
      daily: [],
      firstSessionDate: null,
      totalSessions: null,
    });
  });
});

describe("ClaudeStatsCacheReader", () => {
  it("reads the file in the config folder", async () => {
    await writeFile(join(dir, "stats-cache.json"), statsCache());

    expect(reader().read()?.computedThrough).toBe("2026-12-08");
  });

  it("returns null when the file is missing", () => {
    expect(reader().read()).toBeNull();
  });

  it("returns null when the config folder is missing", () => {
    expect(new ClaudeStatsCacheReader({ configDir: join(dir, "absent") }).read()).toBeNull();
  });

  it("returns null for bad JSON and for another version without throwing", async () => {
    const path = join(dir, "stats-cache.json");
    await writeFile(path, "{ truncated");
    expect(reader().read()).toBeNull();

    await writeFile(path, statsCache({ version: 9 }));
    expect(reader().read()).toBeNull();
  });

  it("parses the file once while its size and modified time do not change", async () => {
    const path = join(dir, "stats-cache.json");
    await writeFile(path, statsCache());
    const first = reader();

    const one = first.read();
    const two = first.read();

    expect(two).toBe(one);
  });

  it("reads again when the file changes", async () => {
    const path = join(dir, "stats-cache.json");
    await writeFile(path, statsCache());
    const subject = reader();
    expect(subject.read()?.computedThrough).toBe("2026-12-08");

    await writeFile(path, statsCache({ lastComputedDate: "2026-12-09" }));
    await utimes(path, new Date(), new Date(Date.now() + 5000));

    expect(subject.read()?.computedThrough).toBe("2026-12-09");
  });

  it("stops reporting totals when the file is deleted, and picks it up when it returns", async () => {
    const path = join(dir, "stats-cache.json");
    await writeFile(path, statsCache());
    const subject = reader();
    expect(subject.read()).not.toBeNull();

    await rm(path);
    expect(subject.read()).toBeNull();

    await writeFile(path, statsCache());
    expect(subject.read()).not.toBeNull();
  });

  describe("after a good read", () => {
    it("returns the last good read while the file is half written, and reads it afresh once it is whole", async () => {
      const path = join(dir, "stats-cache.json");
      await writeFile(path, statsCache());
      const subject = reader();
      const good = subject.read();
      expect(good).not.toBeNull();

      await writeFile(path, '{ "version": 5, "lastComputed');
      expect(subject.read()).toBe(good);
      expect(subject.read()).toBe(good);

      await writeFile(path, statsCache({ lastComputedDate: "2026-12-09" }));
      await utimes(path, new Date(), new Date(Date.now() + 5000));
      expect(subject.read()?.computedThrough).toBe("2026-12-09");
    });

    it("returns the last good read when the file cannot be read for another reason", async () => {
      const path = join(dir, "stats-cache.json");
      await writeFile(path, statsCache());
      const subject = reader();
      const good = subject.read();

      // The same name is now a folder: it is there, but it cannot be read as a file.
      await rm(path);
      await mkdir(path);

      expect(subject.read()).toBe(good);
    });

    it("returns null when the file has been deleted, because a deleted file is not a lock", async () => {
      const path = join(dir, "stats-cache.json");
      await writeFile(path, statsCache());
      const subject = reader();
      expect(subject.read()).not.toBeNull();

      await rm(path);

      expect(subject.read()).toBeNull();
    });

    it("returns null when the file turns into a layout it does not read", async () => {
      const path = join(dir, "stats-cache.json");
      await writeFile(path, statsCache());
      const subject = reader();
      expect(subject.read()).not.toBeNull();

      await writeFile(path, statsCache({ version: 6 }));
      await utimes(path, new Date(), new Date(Date.now() + 5000));

      expect(subject.read()).toBeNull();
    });

    it("returns null for a file that was never read whole", async () => {
      await writeFile(join(dir, "stats-cache.json"), '{ "version": 5, "lastComputed');

      expect(reader().read()).toBeNull();
    });
  });
});
