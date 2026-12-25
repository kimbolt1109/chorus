import { describe, expect, it } from "vitest";

import { appendTail, OUTPUT_TAIL_CHARS } from "./outputTail.js";

describe("appendTail", () => {
  it("adds text while the result fits", () => {
    expect(appendTail("ab", "cd", 10)).toBe("abcd");
  });

  it("keeps only the newest characters past the limit", () => {
    expect(appendTail("abcdef", "ghij", 8)).toBe("cdefghij");
    expect(appendTail("abc", "defghij", 4)).toBe("ghij");
  });

  it("bounds output at the shared limit by default", () => {
    const grown = appendTail("x".repeat(OUTPUT_TAIL_CHARS), "new");
    expect(grown).toHaveLength(OUTPUT_TAIL_CHARS);
    expect(grown.endsWith("new")).toBe(true);
  });
});
