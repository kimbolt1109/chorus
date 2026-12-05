import { describe, expect, it } from "vitest";

import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  plannedTask,
  profile,
  routingContext,
  SOL,
  usage,
} from "../team.fixtures.js";
import {
  minimumWorkers,
  pickWorkers,
  staffingCeiling,
  variantFor,
  workerCount,
} from "./staffing.js";

describe("workerCount", () => {
  it("returns 1 for a solo task whatever n says", () => {
    expect(workerCount(plannedTask("a", { topology: "solo", n: 4 }))).toBe(1);
  });

  it("returns n for best_of_n and 2 when n is not set", () => {
    expect(workerCount(plannedTask("a", { topology: "best_of_n", n: 3 }))).toBe(3);
    expect(workerCount(plannedTask("a", { topology: "best_of_n" }))).toBe(2);
  });

  it("returns 2 for a debate", () => {
    expect(workerCount(plannedTask("a", { topology: "debate" }))).toBe(2);
  });
});

describe("minimumWorkers", () => {
  it("returns 1 for solo and 2 for the topologies that compare workers", () => {
    expect(minimumWorkers(plannedTask("a", { topology: "solo" }))).toBe(1);
    expect(minimumWorkers(plannedTask("a", { topology: "best_of_n", n: 4 }))).toBe(2);
    expect(minimumWorkers(plannedTask("a", { topology: "debate" }))).toBe(2);
  });
});

describe("staffingCeiling", () => {
  it("returns the session limits of the distinct profiles, counted once each", () => {
    const prefs = [OPUS, { ...OPUS, model: "sonnet" }, SOL];
    expect(staffingCeiling(prefs, routingContext(), 8)).toBe(4);
  });

  it("returns the cap when the profiles could run more than maxParallel", () => {
    expect(staffingCeiling([OPUS, SOL], routingContext(), 3)).toBe(3);
  });

  it("counts a busy profile at its full limit", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 2 } });
    expect(staffingCeiling([OPUS], ctx, 8)).toBe(2);
  });

  it("leaves out profiles that are out of quota or disabled", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
        { profile: profile(AGY, "acp", { maxConcurrentSessions: 3 }), capabilities: CAPABILITIES },
      ],
      quota: { [AGY]: usage(AGY, 99) },
    });
    expect(staffingCeiling([OPUS, SOL, GEMINI], ctx, 8)).toBe(2);
  });

  it("returns 0 for preferences that name no usable profile", () => {
    expect(staffingCeiling([], routingContext(), 8)).toBe(0);
  });
});

describe("pickWorkers", () => {
  it("returns workers on different profiles when they are available", () => {
    expect(pickWorkers([OPUS, SOL], 2, routingContext())).toEqual([OPUS, SOL]);
  });

  it("reuses a profile once the others are used up, within its session limit", () => {
    expect(pickWorkers([OPUS], 2, routingContext())).toEqual([OPUS, OPUS]);
  });

  it("returns fewer workers than asked when capacity runs out", () => {
    expect(pickWorkers([OPUS], 3, routingContext())).toEqual([OPUS, OPUS]);
  });

  it("returns an empty list when no preference is available", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 2 } });
    expect(pickWorkers([OPUS], 1, ctx)).toEqual([]);
  });

  it("leaves the context it was given unchanged", () => {
    const ctx = routingContext();
    pickWorkers([OPUS, SOL], 2, ctx);
    expect(ctx.activeSessions).toEqual({});
  });
});

describe("variantFor", () => {
  it("returns null for a solo task", () => {
    expect(variantFor(plannedTask("a", { topology: "solo" }), 0, 1)).toBeNull();
  });

  it("returns an attempt variant for best_of_n and a proposal variant for a debate", () => {
    expect(variantFor(plannedTask("a", { topology: "best_of_n" }), 1, 3)).toEqual({
      index: 1,
      of: 3,
      mode: "attempt",
    });
    expect(variantFor(plannedTask("a", { topology: "debate" }), 0, 2)).toEqual({
      index: 0,
      of: 2,
      mode: "proposal",
    });
  });
});
