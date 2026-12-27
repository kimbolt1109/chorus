import { describe, expect, it } from "vitest";

import { shortLine } from "./shortLine.js";

describe("shortLine", () => {
  it("joins lines and drops characters that hide or reorder text", () => {
    expect(shortLine("  rm\r\n -rf\u202e\u200b x\u0007 ", 80)).toBe("rm -rf x");
  });

  it("cuts a long text and marks the cut", () => {
    expect(shortLine("abcdef", 6)).toBe("abcdef");
    expect(shortLine("abcdefg", 6)).toBe("abcde…");
    expect(shortLine("ab😀cd", 4)).toBe("ab\ufffd…");
  });
});
