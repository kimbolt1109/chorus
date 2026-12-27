import { describe, expect, it } from "vitest";

import { WholeLines } from "./lineSplitter.js";

describe("WholeLines", () => {
  it("joins the pieces of a line and drops the line end, also the Windows one", () => {
    const lines = new WholeLines();
    expect(lines.add("on")).toEqual([]);
    expect(lines.add("e\r\ntwo\n\nthr")).toEqual(["one", "two", ""]);
    expect(lines.end()).toEqual(["thr"]);
    expect(lines.end()).toEqual([]);
  });
});
