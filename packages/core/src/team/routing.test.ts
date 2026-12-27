import { describe, expect, it } from "vitest";

import {
  atSessionLimit,
  pickAssignee,
  pickReviewers,
  profileHeadroom,
  providerIdentityOf,
  withSessionReserved,
} from "./routing.js";
import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  GEMINI,
  modelRef,
  OPUS,
  profile,
  routingContext,
  SOL,
  usage,
} from "./team.fixtures.js";

describe("profileHeadroom", () => {
  it("returns disabled when the profile is not in the context", () => {
    expect(profileHeadroom("ghost", routingContext())).toBe("disabled");
  });

  it("returns disabled when the profile is switched off", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
      ],
    });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("disabled");
  });

  it("returns exhausted when any quota window is at the cutoff", () => {
    const ctx = routingContext({ quota: { [CLAUDE]: usage(CLAUDE, 10, 90) } });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("exhausted");
  });

  it("returns available when every quota window is below the cutoff", () => {
    const ctx = routingContext({ quota: { [CLAUDE]: usage(CLAUDE, 10, 89.9) } });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("available");
  });

  it("returns available when quota is null or unknown", () => {
    const ctx = routingContext({ quota: { [CLAUDE]: null } });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("available");
    expect(profileHeadroom(CODEX, ctx)).toBe("available");
  });

  it("returns busy when open sessions reach the profile's maximum", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 2 } });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("busy");
  });

  it("returns busy while the provider does not answer, so that new work goes elsewhere", () => {
    const ctx = routingContext({ unreachable: [CLAUDE] });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("busy");
    expect(pickAssignee([OPUS, SOL], ctx)).toEqual(SOL);
    expect(pickAssignee([OPUS], ctx)).toBeNull();
  });

  it("returns available while open sessions are below the maximum", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 1 } });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("available");
  });

  it("returns exhausted rather than busy when both apply", () => {
    const ctx = routingContext({
      quota: { [CLAUDE]: usage(CLAUDE, 95) },
      activeSessions: { [CLAUDE]: 2 },
    });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("exhausted");
  });

  it("returns disabled rather than exhausted when both apply", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
      ],
      quota: { [CLAUDE]: usage(CLAUDE, 99) },
    });
    expect(profileHeadroom(CLAUDE, ctx)).toBe("disabled");
  });
});

describe("atSessionLimit", () => {
  it("is true once the profile runs as many sessions as it allows, whatever its quota", () => {
    const full = routingContext({
      activeSessions: { [CLAUDE]: 2 },
      quota: { [CLAUDE]: usage(CLAUDE, 99) },
    });
    expect(atSessionLimit(CLAUDE, full)).toBe(true);
    expect(atSessionLimit(CLAUDE, routingContext({ activeSessions: { [CLAUDE]: 1 } }))).toBe(false);
    expect(atSessionLimit("ghost", full)).toBe(false);
  });
});

describe("withSessionReserved", () => {
  it("adds one open session to the profile", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 1 } });
    expect(withSessionReserved(ctx, CLAUDE).activeSessions[CLAUDE]).toBe(2);
  });

  it("starts counting from zero for a profile with no sessions", () => {
    expect(withSessionReserved(routingContext(), CODEX).activeSessions[CODEX]).toBe(1);
  });

  it("leaves the original context untouched", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 1 } });
    withSessionReserved(ctx, CLAUDE);
    expect(ctx.activeSessions[CLAUDE]).toBe(1);
  });
});

describe("pickAssignee", () => {
  it("returns the first available pref", () => {
    expect(pickAssignee([OPUS, SOL], routingContext())).toEqual(OPUS);
  });

  it("uses a model's quota pool when another pool on the same provider is depleted", () => {
    const sonnet = modelRef(AGY, "sonnet");
    const snapshot = usage(AGY, 100, 40);
    const ctx = routingContext({
      profiles: [
        {
          profile: profile(AGY, "acp"),
          capabilities: CAPABILITIES,
          models: [
            { id: GEMINI.model, label: "Gemini", efforts: [], quotaPool: "gemini" },
            { id: sonnet.model, label: "Sonnet", efforts: [], quotaPool: "3p" },
          ],
        },
      ],
      quota: {
        [AGY]: {
          ...snapshot,
          windows: [
            { ...snapshot.windows[0]!, pool: "gemini" },
            { ...snapshot.windows[1]!, pool: "3p" },
          ],
        },
      },
    });
    expect(pickAssignee([GEMINI, sonnet], ctx)).toEqual(sonnet);
    expect(pickAssignee([GEMINI], ctx)).toBeNull();
  });

  it("skips prefs that are busy, exhausted or disabled", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
        { profile: profile(AGY, "acp", { enabled: false }), capabilities: CAPABILITIES },
        { profile: profile("claude-b", "claude"), capabilities: CAPABILITIES },
      ],
      quota: { "claude-b": usage("claude-b", 95) },
      activeSessions: { [CLAUDE]: 2 },
    });
    expect(pickAssignee([OPUS, modelRef("claude-b", "opus"), GEMINI, SOL], ctx)).toEqual(SOL);
  });

  it("returns null when no pref is available", () => {
    const ctx = routingContext({ activeSessions: { [CLAUDE]: 2 } });
    expect(pickAssignee([OPUS], ctx)).toBeNull();
    expect(pickAssignee([], ctx)).toBeNull();
  });

  it("prefers a profile that is not being avoided", () => {
    expect(pickAssignee([OPUS, SOL], routingContext(), [CLAUDE])).toEqual(SOL);
  });

  it("falls back to an avoided profile when nothing else is available", () => {
    const ctx = routingContext({ activeSessions: { [CODEX]: 2 } });
    expect(pickAssignee([OPUS, SOL], ctx, [CLAUDE])).toEqual(OPUS);
  });

  it("returns null when reserving a session makes the only pref busy", () => {
    const ctx = withSessionReserved(routingContext({ activeSessions: { [CLAUDE]: 1 } }), CLAUDE);
    expect(pickAssignee([OPUS], ctx, [CLAUDE])).toBeNull();
  });
});

describe("pickReviewers", () => {
  const prefs = [OPUS, SOL, GEMINI];

  it("chooses reviewers from different providers", () => {
    const reviewers = pickReviewers(OPUS, prefs, 2, routingContext());
    expect(reviewers).toEqual([
      { ref: SOL, independent: true },
      { ref: GEMINI, independent: true },
    ]);
  });

  it("excludes other accounts and models from the worker's provider", () => {
    const sameKind = modelRef("claude-b", "opus");
    const sameProfile = modelRef(CLAUDE, "sonnet");
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        { profile: profile("claude-b", "claude"), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
      ],
    });
    expect(pickReviewers(OPUS, [sameProfile, sameKind, SOL], 3, ctx)).toEqual([
      { ref: SOL, independent: true },
    ]);
  });

  it("returns no reviewer when the only options share the worker's profile", () => {
    const sibling = modelRef(CLAUDE, "sonnet");
    expect(pickReviewers(OPUS, [OPUS, sibling], 1, routingContext())).toEqual([]);
  });

  it("requires a CLI with native read-only support", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        {
          profile: profile(AGY, "acp"),
          capabilities: { ...CAPABILITIES, permissionModes: ["ask", "full"] },
        },
      ],
    });
    expect(pickReviewers(OPUS, [GEMINI], 1, ctx)).toEqual([]);
  });

  it("never picks the worker's exact ref, whatever its effort", () => {
    const worker = { ...OPUS, effort: "high" as const };
    const reviewers = pickReviewers(worker, [{ ...OPUS, effort: "low" }, SOL], 2, routingContext());
    expect(reviewers.map((reviewer) => reviewer.ref)).toEqual([SOL]);
  });

  it("never picks the same ref twice", () => {
    const reviewers = pickReviewers(
      OPUS,
      [SOL, SOL, { ...SOL, effort: "max" }],
      3,
      routingContext(),
    );
    expect(reviewers).toEqual([{ ref: SOL, independent: true }]);
  });

  it("reserves capacity as it picks", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        {
          profile: profile(CODEX, "codex", { maxConcurrentSessions: 1 }),
          capabilities: CAPABILITIES,
        },
      ],
    });
    const reviewers = pickReviewers(OPUS, [SOL, modelRef(CODEX, "terra")], 2, ctx);
    expect(reviewers).toEqual([{ ref: SOL, independent: true }]);
  });

  it("returns at most the requested count", () => {
    expect(pickReviewers(OPUS, prefs, 1, routingContext())).toHaveLength(1);
    expect(pickReviewers(OPUS, prefs, 0, routingContext())).toEqual([]);
  });

  it("skips reviewers that are not available", () => {
    const ctx = routingContext({
      quota: { [CODEX]: usage(CODEX, 99) },
      activeSessions: { [AGY]: 2 },
    });
    expect(pickReviewers(OPUS, prefs, 3, ctx)).toEqual([]);
  });

  it("requires a known worker provider to establish reviewer independence", () => {
    const reviewers = pickReviewers(modelRef("ghost", "x"), [OPUS, SOL], 2, routingContext());
    expect(reviewers).toEqual([]);
  });
});

describe("providerIdentityOf", () => {
  it("is the provider kind, so two accounts of one provider count as the same", () => {
    const context = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude"), capabilities: CAPABILITIES },
        { profile: profile("claude-b", "claude"), capabilities: CAPABILITIES },
        { profile: profile(AGY, "acp", { flavor: "opencode" }), capabilities: CAPABILITIES },
      ],
    });
    expect(providerIdentityOf("claude-b", context)).toBe(providerIdentityOf(CLAUDE, context));
    expect(providerIdentityOf(AGY, context)).toBe("acp:opencode");
    expect(providerIdentityOf("gone", context)).toBe("gone");
  });
});
