import { describe, expect, it } from "vitest";

import { quotedLength } from "./commandLine.js";

describe("the length of an argument on a Windows command line", () => {
  it.each([
    ["plain words", '"plain words"'],
    ["", '""'],
    ['say "hi"', '"say \\"hi\\""'],
    ["C:\\work\\a.ts", '"C:\\work\\a.ts"'],
    ['a\\"b', '"a\\\\\\"b"'],
    ["ends in\\\\", '"ends in\\\\\\\\"'],
  ])("counts the quoting of %j", (text, written) => {
    expect(quotedLength(text)).toBe(written.length);
  });

  it("stays quick on a long row of backslashes", () => {
    expect(quotedLength("\\".repeat(200_000))).toBe(400_002);
  });
});
