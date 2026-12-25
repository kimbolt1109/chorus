import { describe, expect, it } from "vitest";

import { areasOverlap } from "./areas.js";

describe("areasOverlap", () => {
  it("returns true for the same path", () => {
    expect(areasOverlap(["src/a.ts"], ["src/a.ts"])).toBe(true);
  });

  it("returns true when one path is a folder containing the other", () => {
    expect(areasOverlap(["src"], ["src/a/b.ts"])).toBe(true);
    expect(areasOverlap(["src/a/b.ts"], ["src"])).toBe(true);
  });

  it("returns false for siblings that only share a name prefix", () => {
    expect(areasOverlap(["src/app"], ["src/application"])).toBe(false);
  });

  it("returns false for disjoint paths", () => {
    expect(areasOverlap(["src/a"], ["docs", "tests/b"])).toBe(false);
  });

  it("returns true when any pair across the lists overlaps", () => {
    expect(areasOverlap(["docs", "src/a"], ["tests", "src/a/x.ts"])).toBe(true);
  });

  it("matches across backslashes, a leading ./ and a trailing slash", () => {
    expect(areasOverlap(["src\\core\\"], ["./src/core/index.ts"])).toBe(true);
    expect(areasOverlap(["./src/"], ["src/a.ts"])).toBe(true);
  });

  it("returns false when either list is empty", () => {
    expect(areasOverlap([], ["src"])).toBe(false);
    expect(areasOverlap(["src"], [])).toBe(false);
    expect(areasOverlap([], [])).toBe(false);
  });

  it("reads a glob as the folder above its first wildcard", () => {
    expect(areasOverlap(["src/**"], ["src/a.ts"])).toBe(true);
    expect(areasOverlap(["src/*.ts"], ["src/deep/b.ts"])).toBe(true);
    expect(areasOverlap(["web/**/*.css"], ["server/a.ts"])).toBe(false);
  });

  it("treats the repository root as overlapping everything", () => {
    expect(areasOverlap(["./"], ["src/a.ts"])).toBe(true);
  });

  it("returns true for paths that differ only in letter case", () => {
    expect(areasOverlap(["Src/Core"], ["src/core/index.ts"])).toBe(true);
  });

  it("returns true across repeated and mixed slashes", () => {
    expect(areasOverlap(["src//core/"], ["src\\core\\index.ts"])).toBe(true);
  });

  it("treats a lone dot, with or without a slash, as the repository root", () => {
    expect(areasOverlap(["."], ["src/a.ts"])).toBe(true);
    expect(areasOverlap(["./."], ["docs"])).toBe(true);
  });

  it("returns false for siblings whose names only differ in case at a boundary", () => {
    expect(areasOverlap(["Src/App"], ["src/application"])).toBe(false);
  });
});
