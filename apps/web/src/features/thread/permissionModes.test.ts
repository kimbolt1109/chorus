import { describe, expect, it } from "vitest";

import {
  canCycleModes,
  modeHint,
  modeLabel,
  modeSentence,
  modeTone,
  nextMode,
} from "./permissionModes";

describe("permission modes", () => {
  it("cycles through the supported modes in order and wraps", () => {
    expect(nextMode("plan", ["plan", "ask", "edits"])).toBe("ask");
    expect(nextMode("edits", ["plan", "ask", "edits"])).toBe("plan");
  });

  it("skips modes the provider does not support", () => {
    expect(nextMode("plan", ["plan", "full"])).toBe("full");
    expect(nextMode("full", ["plan", "full"])).toBe("plan");
  });

  it("falls back to every mode when support is unknown", () => {
    expect(nextMode("ask", undefined)).toBe("edits");
  });

  it("stays put when the provider has a single mode", () => {
    expect(nextMode("ask", ["ask"])).toBe("ask");
    expect(nextMode("ask", [])).toBe("ask");
  });

  it("leads from an unsupported mode to a supported one, also when there is only one", () => {
    expect(nextMode("ask", ["full"])).toBe("full");
    expect(nextMode("full", ["plan", "ask"])).toBe("plan");
  });

  it("tints the modes that change risk", () => {
    expect(modeTone("plan")).toBe("plan");
    expect(modeTone("full")).toBe("full");
    expect(modeTone("auto")).toBe("full");
    expect(modeTone("ask")).toBeUndefined();
    expect(modeTone("edits")).toBeUndefined();
  });

  it("labels and explains every mode", () => {
    for (const mode of ["plan", "ask", "edits", "auto", "full"] as const) {
      expect(modeLabel(mode)).toBeTruthy();
      expect(modeHint(mode)).toBeTruthy();
    }
  });

  it("offers the cycle control only when there is something to cycle to", () => {
    const base = {
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: false,
      supportsModeSwitch: false,
      supportsApprovals: false,
      supportsQuestions: false,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: false,
      supportsImages: false,
      streamsCommandOutput: false,
      hasBackgroundWork: false,
      reportsQuota: false,
    };
    expect(canCycleModes("ask", { ...base, permissionModes: ["ask"] })).toBe(false);
    expect(canCycleModes("ask", { ...base, permissionModes: ["full"] })).toBe(true);
    expect(canCycleModes("ask", { ...base, permissionModes: ["plan", "ask"] })).toBe(true);
    expect(canCycleModes("ask", undefined)).toBe(false);
  });
});

describe("modeSentence", () => {
  it("words every mode for the header and the picker, and keeps the short label inside it", () => {
    expect(modeSentence("ask")).toBe("Ask before changes");
    expect(modeSentence("plan")).toBe("Plan only");
    for (const mode of ["plan", "ask", "edits", "auto", "full"] as const) {
      expect(modeSentence(mode)).toContain(modeLabel(mode));
    }
  });
});
