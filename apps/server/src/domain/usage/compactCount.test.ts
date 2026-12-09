import { describe, expect, it } from "vitest";

import { formatCompactCount } from "@/domain/usage/compactCount.js";

describe("formatCompactCount", () => {
  it.each([
    [0, "0"],
    [950, "950"],
    [999, "999"],
    [1_000, "1k"],
    [12_345, "12.3k"],
    [183_700_000, "183.7m"],
    [1_000_000_000, "1b"],
    [25_400_000_000, "25.4b"],
    [38_600_000_000, "38.6b"],
  ])("writes %d as %s", (count, text) => {
    expect(formatCompactCount(count)).toBe(text);
  });

  it("rounds up into the next unit instead of writing 1000.0m", () => {
    expect(formatCompactCount(999_970_000)).toBe("1b");
    expect(formatCompactCount(999_970)).toBe("1m");
  });

  it("reads a negative or fractional count as a whole count of at least zero", () => {
    expect(formatCompactCount(-5)).toBe("0");
    expect(formatCompactCount(41.6)).toBe("42");
  });
});
