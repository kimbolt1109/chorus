import { describe, expect, it } from "vitest";

import { aRun, aThread } from "@tests/support/entities.js";

import { undoneRuns } from "./fileRestore.js";

const runs = (count: number) =>
  Array.from({ length: count }, (_, index) => aRun({ id: `r${index + 1}`, ordinal: index + 1 }));

const undone = (count: number, ...restores: Array<[toOrdinal: number, afterOrdinal: number]>) =>
  [
    ...undoneRuns(
      aThread({
        fileRestores: restores.map(([toOrdinal, afterOrdinal]) => ({ toOrdinal, afterOrdinal })),
      }),
      runs(count),
    ),
  ].join(" ");

describe("the turns whose file changes were undone", () => {
  it("are none in a thread whose files were never put back", () => {
    expect(undoneRuns(aThread(), runs(3)).size).toBe(0);
  });

  it("are the turn the files went back to and all after it, but not later work", () => {
    expect(undone(3, [2, 3])).toBe("r2 r3");
    expect(undone(5, [2, 3])).toBe("r2 r3");
  });

  it("grow with a restore to an earlier turn", () => {
    expect(undone(3, [3, 3], [1, 3])).toBe("r1 r2 r3");
  });

  it("are given back by a later restore to a turn that still had them", () => {
    expect(undone(3, [1, 3], [3, 3])).toBe("r3");
    expect(undone(4, [2, 3], [3, 4])).toBe("r3 r4");
  });

  it("stay undone when the files go back to a turn that began without them", () => {
    expect(undone(5, [2, 3], [5, 5])).toBe("r2 r3 r5");
  });
});
