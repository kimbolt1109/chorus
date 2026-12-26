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
});
