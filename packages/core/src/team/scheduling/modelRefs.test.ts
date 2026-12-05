import { describe, expect, it } from "vitest";

import { CLAUDE, CODEX, modelRef, OPUS } from "../team.fixtures.js";
import { isSameModelRef } from "./modelRefs.js";

describe("isSameModelRef", () => {
  it("matches on profile and model and ignores effort", () => {
    expect(isSameModelRef({ ...OPUS, effort: "high" }, { ...OPUS, effort: "low" })).toBe(true);
  });

  it("differs when the model or the profile differs", () => {
    expect(isSameModelRef(OPUS, modelRef(CLAUDE, "sonnet"))).toBe(false);
    expect(isSameModelRef(OPUS, modelRef(CODEX, "opus"))).toBe(false);
  });
});
