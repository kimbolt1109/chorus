import { describe, expect, it } from "vitest";

import { descendantsOf, type ProcessRow } from "./processTree.mjs";

function row(ProcessId: number, ParentProcessId: number, StartedMs: number | null): ProcessRow {
  return { ProcessId, ParentProcessId, StartedMs };
}

function pids(rows: ProcessRow[], root: number): number[] {
  return descendantsOf(rows, root)
    .map((found) => found.ProcessId)
    .sort((left, right) => left - right);
}

describe("descendantsOf", () => {
  it("finds children and grandchildren but not the root or its siblings", () => {
    const rows = [
      row(1, 0, 10),
      row(10, 1, 100),
      row(11, 10, 200),
      row(12, 11, 200),
      row(13, 1, 50),
    ];
    expect(pids(rows, 10)).toEqual([11, 12]);
  });

  it("leaves out an older process whose dead parent's id was given to the root", () => {
    const rows = [row(10, 1, 1000), row(11, 10, 1001), row(500, 10, 5), row(501, 500, 2000)];
    expect(pids(rows, 10)).toEqual([11]);
  });

  it("leaves out an older process whose dead parent's id was given to a descendant", () => {
    const rows = [row(10, 1, 1000), row(11, 10, 1500), row(500, 11, 1200)];
    expect(pids(rows, 10)).toEqual([11]);
  });

  it("leaves out a process whose start time is not known, and finds nothing for an unknown root", () => {
    const rows = [row(10, 1, 1000), row(11, 10, null), row(12, 10, 1000)];
    expect(pids(rows, 10)).toEqual([12]);
    expect(pids(rows, 99)).toEqual([]);
    expect(pids([row(10, 1, null), row(12, 10, 1000)], 10)).toEqual([]);
  });

  it("ends when reused ids make a loop", () => {
    const rows = [row(0, 0, 1), row(10, 12, 1000), row(11, 10, 1000), row(12, 11, 1000)];
    expect(pids(rows, 10)).toEqual([11, 12]);
    expect(pids(rows, 0)).toEqual([]);
  });
});
