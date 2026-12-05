import { describe, expect, it } from "vitest";

import {
  CAPABILITIES,
  CLAUDE,
  CODEX,
  OPUS,
  profile,
  routingContext,
  SOL,
  usage,
} from "../team.fixtures.js";
import { allPrefsDepleted } from "./depletion.js";

describe("allPrefsDepleted", () => {
  it("returns true when every pref is exhausted or disabled", () => {
    const ctx = routingContext({
      profiles: [
        { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
        { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
      ],
      quota: { [CODEX]: usage(CODEX, 100) },
    });
    expect(allPrefsDepleted([OPUS, SOL], ctx)).toBe(true);
  });

  it("returns false when a pref is only busy", () => {
    const ctx = routingContext({
      quota: { [CLAUDE]: usage(CLAUDE, 100) },
      activeSessions: { [CODEX]: 2 },
    });
    expect(allPrefsDepleted([OPUS, SOL], ctx)).toBe(false);
  });

  it("returns true for an empty list", () => {
    expect(allPrefsDepleted([], routingContext())).toBe(true);
  });
});
