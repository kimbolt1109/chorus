import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";
import { parseCreateTimerInput } from "./timerInput.js";

describe("parseCreateTimerInput", () => {
  const base = { hours: 3, minutes: 30, ampm: "PM", message: "hello" };

  it("accepts an array of terminal handles", () => {
    const parsed = parseCreateTimerInput({
      ...base,
      terminalHandles: ["term_a", "term_b"],
    });
    expect(parsed.terminalHandles).toEqual(["term_a", "term_b"]);
  });

  it("still accepts the legacy singular terminalHandle", () => {
    const parsed = parseCreateTimerInput({ ...base, terminalHandle: "term_a" });
    expect(parsed.terminalHandles).toEqual(["term_a"]);
  });

  it("trims and de-duplicates handles while preserving order", () => {
    const parsed = parseCreateTimerInput({
      ...base,
      terminalHandles: [" term_a ", "term_b", "term_a"],
    });
    expect(parsed.terminalHandles).toEqual(["term_a", "term_b"]);
  });

  it("rejects an empty handle list and blank entries", () => {
    expect(() => parseCreateTimerInput({ ...base, terminalHandles: [] })).toThrow(
      "at least one terminalHandle",
    );
    expect(() => parseCreateTimerInput({ ...base, terminalHandles: ["ok", "  "] })).toThrow(
      "terminalHandles",
    );
    expect(() => parseCreateTimerInput(base)).toThrow("terminalHandles");
  });

  it("resolves a targetTime string together with multiple handles", () => {
    const parsed = parseCreateTimerInput({
      ...base,
      targetTime: "3:30 PM",
      terminalHandles: ["term_a", "term_b"],
    });
    expect(parsed.hours).toBe(3);
    expect(parsed.terminalHandles).toEqual(["term_a", "term_b"]);
  });

  it("supports relative delayMinutes", () => {
    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const parsed = parseCreateTimerInput(
      { delayMinutes: 15, message: "ping", terminalHandles: ["term_a"] },
      now,
    );
    expect(parsed.delayMs).toBe(15 * 60 * 1000);
    expect(parsed.hours).toBe(10);
    expect(parsed.minutes).toBe(15);
    expect(parsed.ampm).toBe("AM");
  });

  it("rejects out-of-range delayMinutes", () => {
    expect(() =>
      parseCreateTimerInput({ delayMinutes: 0, message: "bad", terminalHandles: ["term_a"] }),
    ).toThrow(ValidationError);
    expect(() =>
      parseCreateTimerInput({ delayMinutes: 2000, message: "bad", terminalHandles: ["term_a"] }),
    ).toThrow(ValidationError);
  });
});
