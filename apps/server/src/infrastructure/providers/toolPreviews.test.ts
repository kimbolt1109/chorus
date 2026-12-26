import { describe, expect, it } from "vitest";

import { PREVIEW_MAX, previewEnd, previewStart, resultFields } from "./toolPreviews.js";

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

  it("marks a result only when part of it is left out", () => {
    expect(resultFields("short")).toEqual({ resultPreview: "short" });
    expect(resultFields("")).toEqual({});
    expect(resultFields(undefined)).toEqual({});
    expect(resultFields("y".repeat(PREVIEW_MAX + 1))).toEqual({
      resultPreview: "y".repeat(PREVIEW_MAX),
      resultTruncated: true,
    });
  });
});
