import type { DiffFile } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { shareOutDiff } from "./diffShares.js";

const bytes = (text: string): number => Buffer.byteLength(text);

/** A file whose patch is `lines` lines long; every line names the file. */
function file(path: string, lines: number, overrides: Partial<DiffFile> = {}): DiffFile {
  const patch = Array.from({ length: lines }, (_, at) => `+${path} line ${at}\n`).join("");
  return {
    path,
    kind: "modify",
    additions: lines,
    deletions: 0,
    binary: false,
    truncated: false,
    patch: `diff --git a/${path} b/${path}\n${patch}`,
    ...overrides,
  };
}

const share = (files: DiffFile[], budget: number): string =>
  shareOutDiff({ baseRef: "abc", files }, budget);

/** Which files the text shows, and how: whole, cut or not at all. */
function shown(files: readonly DiffFile[], text: string) {
  return files.map(({ path, patch }) => {
    if (patch !== "" && text.includes(patch)) return "whole";
    return text.includes(`(${path} is cut here`) ? "cut" : "named";
  });
}

function random(seed: number) {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % below;
  };
}

describe("sharing out a judge's view of a change", () => {
  it("shows a change whole when it fits, however long one file is", () => {
    const files = [file("src/long.ts", 700), file("src/short.ts", 3)];
    expect(bytes(files[0]!.patch)).toBeGreaterThan(8_000);
    expect(share(files, 24_000)).toBe(files.map(({ patch }) => patch).join(""));
  });

  it("shows something of every file when the first ones are large", () => {
    const files = Array.from({ length: 30 }, (_, at) => file(`src/f${at}.ts`, at < 6 ? 900 : 12));
    const text = share(files, 24_000);
    expect(shown(files, text)).toEqual(files.map((_, at) => (at < 6 ? "cut" : "whole")));
    expect(text).not.toContain("not shown");
    expect(bytes(text)).toBeLessThanOrEqual(24_000);
    // In git's order.
    const starts = files.map(({ path }) => text.indexOf(`diff --git a/${path} `));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("only names a lock file, a snapshot and a binary file beside real work", () => {
    const files = [
      file("pnpm-lock.yaml", 400, { deletions: 12 }),
      file("src/a.ts", 4),
      file("ui/__snapshots__/App.test.tsx.snap", 50),
      file("logo.png", 0, { binary: true, patch: "" }),
    ];
    const text = share(files, 24_000);
    expect(text).toBe(
      `${files[1]!.patch}(3 files not shown: pnpm-lock.yaml +400 -12, ui/__snapshots__/App.test.tsx.snap +50 -0, logo.png binary)\n`,
    );
  });

  it("shows a lock file when the change holds nothing else to read", () => {
    const files = [file("pnpm-lock.yaml", 5), file("logo.png", 0, { binary: true, patch: "" })];
    const text = share(files, 24_000);
    expect(text).toBe(`${files[0]!.patch}(1 file not shown: logo.png binary)\n`);
  });

  it("shows the small files of a very wide change, and names the others", () => {
    const files = Array.from({ length: 200 }, (_, at) => file(`src/dir/f${at}.ts`, 5 + (at % 40)));
    const text = share(files, 12_000);
    const seen = shown(files, text);
    expect(bytes(text)).toBeLessThanOrEqual(12_000);
    expect(seen).toContain("whole");
    const named = seen.filter((how) => how === "named").length;
    expect(text).toContain(`(${named} files not shown: `);
    expect(text).toMatch(/ and \d+ more\)\n$/);
    const largestShown = Math.max(
      ...files.filter((_, at) => seen[at] === "whole").map(({ additions }) => additions),
    );
    const smallestNamed = Math.min(
      ...files.filter((_, at) => seen[at] === "named").map(({ additions }) => additions),
    );
    expect(largestShown).toBeLessThanOrEqual(smallestNamed);
  });

  it("says that a file git already cut is not all there", () => {
    const text = share([file("src/a.ts", 3, { truncated: true })], 24_000);
    expect(text).toMatch(/line 2\n\(src\/a\.ts is cut here: over the size limit\)\n$/);
  });

  it("says nothing of an empty change", () => {
    expect(share([], 24_000)).toBe("");
  });

  it("never goes past its budget, and cuts only the longest files, all to the same length", () => {
    const next = random(11);
    for (let round = 0; round < 400; round += 1) {
      const files = Array.from({ length: 1 + next(60) }, (_, at) => {
        const path = `${"deep/".repeat(next(6))}é${at}${next(9) === 0 ? ".snap" : ".ts"}`;
        if (next(12) === 0) return file(path, 0, { binary: true, patch: "" });
        return file(path, next(5) === 0 ? next(1_200) : next(40));
      });
      const budget = [12_000, 16_000, 24_000][next(3)]!;
      const text = share(files, budget);
      const seen = shown(files, text);
      expect(bytes(text)).toBeLessThanOrEqual(budget);
      const sizes = (how: string) =>
        files.filter((_, at) => seen[at] === how).map(({ patch }) => bytes(patch));
      const cutSizes = sizes("cut");
      if (cutSizes.length > 0) {
        expect(Math.max(0, ...sizes("whole"))).toBeLessThanOrEqual(Math.min(...cutSizes));
        const kept = files
          .filter((_, at) => seen[at] === "cut")
          .map(({ path }) => {
            const start = text.indexOf(`diff --git a/${path} `);
            return bytes(text.slice(start, text.indexOf(`(${path} is cut here`)));
          });
        const longestLine = 90;
        expect(Math.max(...kept) - Math.min(...kept)).toBeLessThan(longestLine);
      }
    }
  });
});
