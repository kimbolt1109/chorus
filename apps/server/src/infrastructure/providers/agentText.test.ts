import { describe, expect, it } from "vitest";

import { folderLine, literalLine, proseLine } from "./agentText.js";

describe("proseLine", () => {
  it("joins lines and drops characters that nobody sees", () => {
    expect(proseLine("  Push\r\n the\u202e\u200b tag?\u0007 ", 80)).toBe("Push the tag?");
  });

  it("cuts a long text and marks the cut", () => {
    expect(proseLine("abcdef", 6)).toBe("abcdef");
    expect(proseLine("abcdefg", 6)).toBe("abcde…");
    expect(proseLine("ab😀cd", 4)).toBe("ab\ufffd…");
  });
});

describe("folderLine", () => {
  it("keeps each space, and marks what hides or reorders the rest", () => {
    expect(folderLine("C:\\a  b\u3000c", 80)).toBe("C:\\a  b\u3000c");
    expect(folderLine("C:\\a\u202eb\n\u2028c\u200b", 80)).toBe("C:\\a\ufffdb\ufffd\ufffdc\ufffd");
    expect(folderLine("abcdefg", 6)).toBe("abcde…");
  });
});

describe("literalLine", () => {
  it("marks each character that could hide in a path or a command", () => {
    expect(literalLine("C:\\work\\led\u200bger\u202e", 80)).toBe("C:\\work\\led\ufffdger\ufffd");
    expect(literalLine("rm -rf\n  a\u00a0b\u0007", 80)).toBe("rm -rf a\ufffdb\ufffd");
    expect(literalLine("abcdefg", 6)).toBe("abcde…");
  });
});
