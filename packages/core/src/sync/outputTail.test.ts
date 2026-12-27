import { describe, expect, it } from "vitest";

import { appendTail, newestText, OUTPUT_TAIL_CHARS } from "./outputTail.js";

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

describe("newestText", () => {
  it("is the live text once that is at least as long as the saved copy", () => {
    expect(newestText("Hello", "Hello world")).toBe("Hello world");
    expect(newestText("", "")).toBe("");
  });

  it("is the saved copy while the stream has nothing or has fallen behind", () => {
    expect(newestText("Hello", null)).toBe("Hello");
    expect(newestText("Hello", undefined)).toBe("Hello");
    expect(newestText("Hello world", "Hello")).toBe("Hello world");
  });

  it("is the live text when the stream is full, although it only holds the end", () => {
    const live = "x".repeat(OUTPUT_TAIL_CHARS);
    expect(newestText("y".repeat(OUTPUT_TAIL_CHARS + 10), live)).toBe(live);
  });
});
