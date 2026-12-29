import { describe, expect, it } from "vitest";

import { clockTime } from "./clockTime.js";

describe("clockTime", () => {
  const at = new Date(2026, 11, 28, 9, 5);

  it("names only the time on the same day", () => {
    expect(clockTime(at.toISOString(), new Date(2026, 11, 28, 23, 0))).toBe("09:05");
  });

  it("adds the day when it is another one", () => {
    expect(clockTime(at.toISOString(), new Date(2026, 11, 27, 23, 0))).toBe("28 Dec, 09:05");
  });
});
