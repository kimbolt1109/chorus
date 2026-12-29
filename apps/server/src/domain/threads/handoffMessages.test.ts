import { describe, expect, it } from "vitest";

import { fitMessages, type HandoffMessage } from "./handoffMessages.js";

const TALK: HandoffMessage[] = [
  { role: "user", text: `FIRST ${"a\n".repeat(5_000)} KEEP THIS`, note: "This turn ended early." },
  { role: "assistant", text: "b".repeat(6_000) },
  { role: "user", text: "never touch the schema" },
  { role: "assistant", text: '"'.repeat(6_000) },
  { role: "user", text: "NEWEST" },
  { role: "assistant", text: "LAST" },
];

const size = (parts: string[]) => parts.join(",\n").length;

describe("fitting the messages of a handoff", () => {
  it.each([16_000, 5_000, 1_500, 400])("stays within a room of %i characters", (room) => {
    const parts = fitMessages(TALK, room);
    expect(size(parts)).toBeLessThanOrEqual(room);
    const text = parts.join("\n");
    expect(text).toContain("FIRST");
    expect(text).toContain("NEWEST");
    expect(text).toContain("LAST");
    if (room >= 5_000) expect(text).toContain("never touch the schema");
    if (room >= 1_500) expect(text).toContain("KEEP THIS");
    for (const part of parts) expect(() => JSON.parse(part) as unknown).not.toThrow();
  });

  it("gives up on a message that has no room at all instead of cutting it for ever", () => {
    for (const room of [0, 5, 30]) expect(fitMessages(TALK, room)).toEqual([]);
    expect(fitMessages([{ role: "user", text: "hi", note: "n".repeat(500) }], 200)).toEqual([]);
  });
});
