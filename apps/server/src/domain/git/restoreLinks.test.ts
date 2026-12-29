import { describe, expect, it } from "vitest";

import { isLeftAlone, tellOfLinks } from "./restoreLinks.js";

describe("what is said of links after files were put back", () => {
  it("is nothing when there were none", () => {
    expect(tellOfLinks({ left: [], unlinked: [] })).toEqual([]);
  });

  it("is where a link led that was taken away, and which files were left alone", () => {
    const left = ["data/1", "data/2", "data/3", "data/4", "data/5", "data/6", "data/7"];
    expect(tellOfLinks({ left, unlinked: [{ path: "shared", target: "D:\\files" }] })).toEqual([
      "Links made since then were taken away, but nothing was changed where they led: shared (to D:\\files).",
      "Left as they are now, because a link leads to another folder there: data/1, data/2, data/3, data/4, data/5 and 2 more.",
    ]);
  });

  it("names every link that was taken away, since nothing else says where it led", () => {
    const unlinked = Array.from({ length: 8 }, (_, at) => ({
      path: `l${at}`,
      target: `D:\\${at}`,
    }));

    const [told] = tellOfLinks({ left: [], unlinked });

    for (const { path, target } of unlinked) expect(told).toContain(`${path} (to ${target})`);
  });
});

describe("a file that was left alone", () => {
  it("is one that is named, or that lies behind a link that is", () => {
    const links = { left: ["data/a.txt", "shared"], unlinked: [] };

    expect(isLeftAlone(links, "data/a.txt")).toBe(true);
    expect(isLeftAlone(links, "shared/deep/b.txt")).toBe(true);
    expect(isLeftAlone(links, "data/b.txt")).toBe(false);
    expect(isLeftAlone(links, "shared.txt")).toBe(false);
  });
});
