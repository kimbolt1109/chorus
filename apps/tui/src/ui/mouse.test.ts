import { describe, expect, it } from "vitest";

import { createMouseFilter, detectMouse, type MouseInput } from "./mouse.js";

function filter() {
  const seen: MouseInput[] = [];
  return { seen, read: createMouseFilter((input) => seen.push(input)) };
}

describe("mouse", () => {
  it("takes clicks and wheel turns out of what is typed", () => {
    const { seen, read } = filter();
    expect(read("a\u001b[<0;12;5Mb\u001b[<0;12;5m\u001b[<64;1;2M\u001b[<65;1;2Mc")).toBe("abc");
    expect(seen).toEqual([
      { kind: "click", row: 5, col: 12 },
      { kind: "wheelUp", row: 2, col: 1 },
      { kind: "wheelDown", row: 2, col: 1 },
    ]);
  });

  it("joins a report and a character that arrive in two reads", () => {
    const { seen, read } = filter();
    expect(read("\u001b[<0;1")).toBe("");
    expect(read("2;5Mx")).toBe("x");
    expect(seen).toHaveLength(1);
    const bytes = Buffer.from("é");
    expect(read(bytes.subarray(0, 1)) + read(bytes.subarray(1))).toBe("é");
  });

  it("passes keys through at once, Escape and arrows included", () => {
    const { read } = filter();
    expect(read("\u001b")).toBe("\u001b");
    expect(read("\u001b[A")).toBe("\u001b[A");
  });

  it("is on unless asked otherwise", () => {
    expect(detectMouse({})).toBe(true);
    expect(detectMouse({ APP_TUI_MOUSE: "0" })).toBe(false);
  });
});
