import { describe, expect, it } from "vitest";

import { tellOfLinks } from "./restoreLinks.js";

describe("what is said of links after files were put back", () => {
  it("is nothing when there were none", () => {
    expect(tellOfLinks({ left: [], unlinked: [] })).toEqual([]);
  });

  it("is where a link led that was taken away, and which files were left alone", () => {
    const left = ["data/1", "data/2", "data/3", "data/4", "data/5", "data/6", "data/7"];
    expect(tellOfLinks({ left, unlinked: [{ path: "shared", target: "D:\\files" }] })).toEqual([
      "Links made since then were taken away, but nothing was changed where they led: shared (to D:\\files).",
      "Left as they are now, because they lie behind a link to another folder: data/1, data/2, data/3, data/4, data/5 and 2 more.",
    ]);
  });
});
