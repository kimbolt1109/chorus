import { describe, expect, it } from "vitest";

import { orderForReader } from "./readerOrder.js";

const records = ["A", "B", "C", "D", "E"].map((label) => ({ label }));
const seen = (seatId: string, round = 1) =>
  orderForReader(records, { councilId: "c-1", round, seatId })
    .map((record) => record.label)
    .join("");

describe("orderForReader", () => {
  it("repeats one reader's order and varies it between readers and rounds", () => {
    expect(seen("seat-chair")).toBe(seen("seat-chair"));
    const orders = ["seat-chair", "seat-verifier", "seat-voice-a", "seat-voice-b"].flatMap(
      (seat) => [seen(seat), seen(seat, 2)],
    );
    expect(new Set(orders).size).toBeGreaterThan(1);
  });
});
