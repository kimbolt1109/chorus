import { describe, expect, it } from "vitest";

import { lastOfLine, oneLine } from "./oneLine.js";

describe("text put on one line", () => {
  it("has no line breaks or control characters", () => {
    expect(oneLine(" a\r\n\tb\u0000c \n", 20)).toBe("a b c");
    expect(lastOfLine(" a\r\n\tb\u0000c \n", 20)).toBe("a b c");
  });

  it("stays within the limit and shows where it was cut", () => {
    expect(oneLine("0123456789", 5)).toBe("0123…");
    expect(lastOfLine("0123456789", 5)).toBe("…6789");
    expect(oneLine("01234", 5)).toBe("01234");
  });

  it("never keeps half of an emoji, wherever the cut falls", () => {
    for (let before = 0; before < 6; before += 1) {
      const text = `${"a".repeat(before)}🚀${"z".repeat(5 - before)}🚀`;
      for (const cut of [oneLine(text, 5), lastOfLine(text, 5)]) {
        expect(cut).not.toMatch(/\p{Cs}/u);
        expect(cut.length).toBeLessThanOrEqual(5);
      }
    }
    expect(oneLine("abc🚀def", 5)).toBe("abc…");
    expect(lastOfLine("abc🚀def", 5)).toBe("…def");
  });
});
