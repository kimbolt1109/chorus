import { describe, expect, it } from "vitest";

import {
  canRest,
  IDLE_SESSION_CLOSE_MS,
  isIdleSessionDue,
  type SessionRestFacts,
} from "./idleSession.js";

const IDLE = IDLE_SESSION_CLOSE_MS.balanced;

function facts(overrides: Partial<SessionRestFacts> = {}): SessionRestFacts {
  return { hasSession: true, busy: false, backgroundPending: 0, canResume: true, ...overrides };
}

describe("idle session resting", () => {
  it("closes by performance profile: performance waits longest, battery shortest", () => {
    expect(IDLE_SESSION_CLOSE_MS).toEqual({
      performance: 30 * 60_000,
      balanced: 10 * 60_000,
      battery: 5 * 60_000,
    });
  });

  it("is due at exactly the idle time and not one millisecond before", () => {
    const at = { ...facts(), lastActivityMs: 1_000_000 };
    expect(isIdleSessionDue(at, 1_000_000 + IDLE - 1, IDLE)).toBe(false);
    expect(isIdleSessionDue(at, 1_000_000 + IDLE, IDLE)).toBe(true);
  });

  it.each([
    ["busy", { busy: true }],
    ["background work pending", { backgroundPending: 1 }],
    ["cannot resume", { canResume: false }],
    ["no session", { hasSession: false }],
  ] as const)("is never due when %s", (_name, override) => {
    const at = { ...facts(override), lastActivityMs: 0 };
    expect(canRest(facts(override))).toBe(false);
    expect(isIdleSessionDue(at, IDLE * 10, IDLE)).toBe(false);
  });

  it("can rest a quiet resumable session", () => {
    expect(canRest(facts())).toBe(true);
  });
});
