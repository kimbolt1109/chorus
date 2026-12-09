import { describe, expect, it } from "vitest";

import {
  depthPenalty,
  foldName,
  matchFolder,
  matchName,
  prepareQuery,
  rankScore,
  recencyBonus,
  scoreToken,
} from "./folderMatch.js";

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("prepareQuery", () => {
  it("splits on spaces and path separators and folds case", () => {
    expect(prepareQuery("  Side   PROJ ")).toEqual(["side", "proj"]);
    expect(prepareQuery("code\\App/web")).toEqual(["code", "app", "web"]);
    expect(prepareQuery("   ")).toEqual([]);
  });

  it("composes Korean text so decomposed input still matches", () => {
    const decomposed = "한글".normalize("NFD");
    expect(prepareQuery(decomposed)).toEqual([foldName("한글")]);
  });
});

describe("scoreToken", () => {
  it("ranks exact above prefix above word start above substring above scattered", () => {
    const exact = scoreToken("web", "web");
    const prefix = scoreToken("web", "website");
    const wordStart = scoreToken("web", "my-web-app");
    const substring = scoreToken("web", "cobweb");
    const scattered = scoreToken("wbp", "web-app");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(scattered);
    expect(scattered).toBeGreaterThan(0);
  });

  it("returns 0 when the letters are not there in order", () => {
    expect(scoreToken("xyz", "web")).toBe(0);
    expect(scoreToken("bw", "web")).toBe(0);
    expect(scoreToken("", "web")).toBe(0);
  });

  it("rejects letters that are spread far apart in a long name", () => {
    expect(scoreToken("side", "sphinxcontrib-devhelp-1.0.2")).toBe(0);
    expect(scoreToken("wsrv", "web-server")).toBeGreaterThan(0);
  });

  it("prefers the shorter name for the same prefix", () => {
    expect(scoreToken("app", "app-two")).toBeGreaterThan(scoreToken("app", "app-two-extra-long"));
  });

  it("matches Korean names", () => {
    expect(scoreToken("문서", "문서")).toBe(100);
    expect(scoreToken("바탕", "바탕 화면")).toBeGreaterThan(80);
  });
});

describe("matchName", () => {
  it("needs every word to match", () => {
    expect(matchName(["side", "proj"], "side projects")).toBeGreaterThan(70);
    expect(matchName(["side", "zzz"], "side projects")).toBe(0);
  });

  it("scores words in the order of the name a little higher", () => {
    expect(matchName(["side", "proj"], "side projects")).toBeGreaterThan(
      matchName(["proj", "side"], "side projects"),
    );
  });
});

describe("matchFolder", () => {
  it("falls back to the folders above for a multi-word query", () => {
    const ancestors = () => ["c:", "side projects"];
    expect(matchFolder(["side", "t3"], "t3", ancestors)).toBeGreaterThan(0);
    expect(matchFolder(["other", "t3"], "t3", ancestors)).toBe(0);
  });

  it("does not look above for a single word", () => {
    let asked = false;
    const ancestors = () => {
      asked = true;
      return ["side projects"];
    };
    expect(matchFolder(["side"], "t3", ancestors)).toBe(0);
    expect(asked).toBe(false);
  });

  it("needs the earlier words in order above the folder", () => {
    expect(matchFolder(["projects", "side", "t3"], "t3", () => ["side projects"])).toBe(0);
  });
});

describe("ranking signals", () => {
  const base = { isGitRepo: false, mtimeMs: null, depth: 1, besideProjects: false };

  it("rewards a Git repository", () => {
    expect(rankScore(80, { ...base, isGitRepo: true }, NOW)).toBeGreaterThan(
      rankScore(80, base, NOW),
    );
  });

  it("rewards recent folders in steps that shrink with age", () => {
    const bonuses = [
      recencyBonus(NOW - 10 * 60_000, NOW),
      recencyBonus(NOW - 5 * HOUR, NOW),
      recencyBonus(NOW - 3 * DAY, NOW),
      recencyBonus(NOW - 20 * DAY, NOW),
      recencyBonus(NOW - 100 * DAY, NOW),
      recencyBonus(NOW - 800 * DAY, NOW),
    ];
    expect(bonuses).toEqual([...bonuses].sort((left, right) => right - left));
    expect(new Set(bonuses).size).toBe(bonuses.length);
    expect(recencyBonus(null, NOW)).toBe(0);
  });

  it("penalises depth from the second level down, up to a cap", () => {
    expect(depthPenalty(0)).toBe(0);
    expect(depthPenalty(1)).toBe(0);
    expect(depthPenalty(3)).toBeGreaterThan(depthPenalty(2));
    expect(depthPenalty(40)).toBe(10);
  });

  it("keeps no match at zero whatever the signals", () => {
    expect(rankScore(0, { ...base, isGitRepo: true, mtimeMs: NOW }, NOW)).toBe(0);
  });

  it("lets a much better name beat a recent Git repository with a weak name", () => {
    const weakButRecentRepo = rankScore(
      scoreToken("app", "wallpaper"),
      { isGitRepo: true, mtimeMs: NOW, depth: 1, besideProjects: true },
      NOW,
    );
    const exact = rankScore(scoreToken("app", "app"), base, NOW);
    expect(exact).toBeGreaterThan(weakButRecentRepo);
  });
});
