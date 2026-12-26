import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { extendedEnd, PREVIEW_MAX, previewEnd, previewStart } from "./toolPreviews.js";

const MEGABYTE = 1024 * 1024;

/** The heap that `keep` adds and that a garbage collection cannot take back. */
function heapKeptBy(keep: () => unknown): number {
  setFlagsFromString("--expose-gc");
  const collectGarbage = runInNewContext("gc") as () => void;
  collectGarbage();
  const before = process.memoryUsage().heapUsed;
  const kept = keep();
  collectGarbage();
  const added = process.memoryUsage().heapUsed - before;
  expect(kept).toBeDefined();
  return added;
}

describe("tool previews", () => {
  it("keeps the start or the end of a long text and leaves a short one alone", () => {
    const long = `first${"x".repeat(PREVIEW_MAX)}last`;
    expect(previewStart(long)).toHaveLength(PREVIEW_MAX);
    expect(previewStart(long).startsWith("firstx")).toBe(true);
    expect(previewEnd(long)).toHaveLength(PREVIEW_MAX);
    expect(previewEnd(long).endsWith("xlast")).toBe(true);
    expect([previewStart("한글 😀"), previewEnd("한글 😀")]).toEqual(["한글 😀", "한글 😀"]);
  });

  it("never splits a character in two at the cut", () => {
    const text = "😀".repeat(PREVIEW_MAX);
    for (const cut of [previewStart(`x${text}`), previewEnd(`${text}x`)]) {
      expect(() => encodeURIComponent(cut)).not.toThrow();
      expect(cut).toHaveLength(PREVIEW_MAX - 1);
    }
  });

  it("does not keep the whole text in memory for the sake of its preview", () => {
    const output = () => "0123456789abcdef".repeat((8 * MEGABYTE) / 16);
    for (const preview of [
      () => previewStart(output()),
      () => previewEnd(output()),
      () => extendedEnd("", output()),
    ]) {
      expect(heapKeptBy(() => preview())).toBeLessThan(4 * MEGABYTE);
    }
  });

  it("follows the end of a text that arrives in pieces", () => {
    const pieces = Array.from({ length: 3000 }, (_, index) => `line ${index} 😀\n`);
    let end = "";
    for (const piece of pieces) end = extendedEnd(end, piece);
    const whole = pieces.join("");
    expect(whole.length).toBeGreaterThan(2 * PREVIEW_MAX);
    expect(whole.endsWith(end)).toBe(true);
    expect(end.length).toBeGreaterThanOrEqual(PREVIEW_MAX - 1);
    expect(end.length).toBeLessThanOrEqual(PREVIEW_MAX);
    expect(() => encodeURIComponent(end)).not.toThrow();
    expect(extendedEnd("a", "b")).toBe("ab");
  });
});
