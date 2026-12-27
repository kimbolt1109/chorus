import { describe, expect, it } from "vitest";

import { hasReset, windowBinds } from "./quotaWindows.js";

describe("windowBinds", () => {
  it("binds every model with a window of no pool", () => {
    expect(windowBinds({ pool: null }, { id: "claude-opus-5-6" })).toBe(true);
  });

  it("binds only the models of the family a window is for", () => {
    expect(windowBinds({ pool: "opus" }, { id: "claude-opus-5-6" })).toBe(true);
    expect(windowBinds({ pool: "opus" }, { id: "default", label: "Opus 5.6" })).toBe(true);
    expect(windowBinds({ pool: "opus" }, { id: "claude-sonnet-5-5", label: "Sonnet" })).toBe(false);
  });

  it("knows by the model an entry stands for what it draws from", () => {
    const standard = { id: "default", label: "Default (recommended)" };
    const now = { ...standard, resolvedModel: "claude-opus-5-5" };
    expect(windowBinds({ pool: "opus" }, now)).toBe(true);
    expect(windowBinds({ pool: "Opus 5.5" }, now)).toBe(true);
    expect(windowBinds({ pool: "sonnet" }, now)).toBe(false);
  });

  it("binds a model of a family nobody can tell, but not one of another tool's pools", () => {
    const standard = { id: "default", label: "Default (recommended)" };
    expect(windowBinds({ pool: "opus" }, standard)).toBe(true);
    expect(windowBinds({ pool: "sonnet" }, standard)).toBe(true);
    expect(windowBinds({ pool: "3p" }, standard)).toBe(false);
  });

  it("goes by the model's own pool where it has one", () => {
    const model = { id: "claude-opus", quotaPool: "3p" };
    expect(windowBinds({ pool: "3p" }, model)).toBe(true);
    expect(windowBinds({ pool: "gemini" }, model)).toBe(false);
  });
});

describe("hasReset", () => {
  const at = Date.parse("2026-12-06T00:00:00.000Z");

  it("is so from the time of the reset on", () => {
    expect(hasReset({ resetsAt: "2026-12-05T23:55:00.000Z" }, at)).toBe(true);
    expect(hasReset({ resetsAt: "2026-12-06T00:05:00.000Z" }, at)).toBe(false);
    expect(hasReset({ resetsAt: null }, at)).toBe(false);
  });
});
