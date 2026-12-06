import { describe, expect, it } from "vitest";

import { hasTextConflictMarkers } from "./teamConflictCheck.js";

describe("hasTextConflictMarkers", () => {
  it("ignores standalone Markdown Setext heading underlines", () => {
    const markdown = [
      "Project Title",
      "=======",
      "",
      "Some paragraph explaining git merge conflicts.",
      "Subheading",
      "-------",
    ].join("\n");

    expect(hasTextConflictMarkers(markdown)).toBe(false);
  });

  it("detects standard 2-way conflict markers in sequence", () => {
    const conflicted = [
      "before",
      "<<<<<<< HEAD",
      "ours",
      "=======",
      "theirs",
      ">>>>>>> feature",
      "after",
    ].join("\n");

    expect(hasTextConflictMarkers(conflicted)).toBe(true);
  });

  it("detects diff3 conflict markers with CRLF line endings", () => {
    const conflicted = [
      "<<<<<<< HEAD",
      "ours",
      "||||||| base",
      "ancestor",
      "=======",
      "theirs",
      ">>>>>>> feature",
    ].join("\r\n");

    expect(hasTextConflictMarkers(conflicted)).toBe(true);
  });

  it("does not trigger on incomplete marker fragments", () => {
    expect(hasTextConflictMarkers("<<<<<<< only opening\n=======\nno closing")).toBe(false);
    expect(hasTextConflictMarkers(">>>>>>> closing\n=======\n<<<<<<< opening")).toBe(false);
  });
});
