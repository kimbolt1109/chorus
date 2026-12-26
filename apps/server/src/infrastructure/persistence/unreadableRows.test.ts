import { describe, expect, it } from "vitest";

import { recordingLogger } from "@tests/support/loggers.js";

import { readRows, rejectUnreadableRow, UnreadableRows } from "./unreadableRows.js";

const ROWS = [{ id: "a" }, { id: "bad" }, { id: "c" }];

function readId(row: Record<string, unknown>): string {
  if (row["id"] === "bad") throw new Error('Stored things row "bad" is not valid JSON');
  return String(row["id"]);
}

describe("readRows", () => {
  it("leaves an unreadable row out and keeps the order of the others", () => {
    const unreadable = new UnreadableRows(recordingLogger().logger);
    expect(readRows("things", ROWS, readId, unreadable.leaveOut)).toEqual(["a", "c"]);
    expect(unreadable.count).toBe(1);
  });

  it("throws the read error when partial lists are rejected", () => {
    expect(() => readRows("things", ROWS, readId, rejectUnreadableRow)).toThrow(/row "bad"/);
  });
});

describe("UnreadableRows", () => {
  it("logs a row once, with its table, its id and the reason", () => {
    const { logger, entries } = recordingLogger();
    const unreadable = new UnreadableRows(logger);
    readRows("things", ROWS, readId, unreadable.leaveOut);
    readRows("things", ROWS, readId, unreadable.leaveOut);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: "warn",
      message: expect.stringContaining('things row "bad" is not valid JSON') as string,
      fields: { table: "things", rowId: "bad" },
    });
  });

  it("counts rows with the same id in different tables apart", () => {
    const unreadable = new UnreadableRows(recordingLogger().logger);
    readRows("things", ROWS, readId, unreadable.leaveOut);
    readRows("others", ROWS, readId, unreadable.leaveOut);
    expect(unreadable.count).toBe(2);
  });
});
