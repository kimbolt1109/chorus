import { describe, expect, it } from "vitest";

import { authoredBrief, withRetryNote } from "./teamPersistence.js";

describe("team brief sections", () => {
  it("returns the authored brief unchanged when Chorus appended nothing", () => {
    expect(authoredBrief("Write first.txt")).toBe("Write first.txt");
  });

  it("appends a retry note as its own section and strips it for comparison", () => {
    const brief = withRetryNote("Write first.txt", "  Use UTF-8  ");

    expect(brief).toContain("Use UTF-8");
    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("keeps the brief as-is for an empty retry note", () => {
    expect(withRetryNote("Write first.txt", "   ")).toBe("Write first.txt");
  });

  it("strips a debate synthesis section as well", () => {
    const brief = `Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming`;

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("strips both appended sections when a debate task is retried", () => {
    const brief = withRetryNote(
      "Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming",
      "Use UTF-8",
    );

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });
});
