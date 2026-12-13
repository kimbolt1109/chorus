import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { limitRows, turnsByProfile, type SeatPlan } from "./councilPlan";

const { providers } = createDemoData().shell;

const CLAUDE = { profileId: "claude", model: "claude-opus-5.5" };
const CODEX = { profileId: "codex", model: "codex-sol" };
const GEMINI = { profileId: "agy", model: "gemini-3.1-pro" };
const DEEPSEEK = { profileId: "opencode", model: "DeepSeek-V4.1-Flash" };

const FUGU: SeatPlan = {
  voices: [CLAUDE, CODEX, GEMINI],
  chair: CLAUDE,
  thinker: CLAUDE,
  verifier: DEEPSEEK,
};

describe("turns", () => {
  it("counts one pass of Fugu per tool", () => {
    expect(Object.fromEntries(turnsByProfile(FUGU, "fugu"))).toEqual({
      claude: 4,
      codex: 2,
      agy: 2,
      opencode: 1,
    });
  });

  it("counts one answer per voice in a quick poll", () => {
    const poll: SeatPlan = { ...FUGU, thinker: null, verifier: null };
    expect(Object.fromEntries(turnsByProfile(poll, "quick_poll"))).toEqual({
      claude: 2,
      codex: 1,
      agy: 1,
    });
  });

  it("pairs each tool with its limit, and none where the tool reports no limit", () => {
    expect(limitRows(FUGU, "fugu", providers)).toEqual([
      { profileId: "claude", label: "Claude", turns: 4, percent: 62 },
      { profileId: "codex", label: "Codex", turns: 2, percent: 31 },
      { profileId: "agy", label: "Antigravity", turns: 2, percent: 84 },
      { profileId: "opencode", label: "OpenCode", turns: 1, percent: null },
    ]);
  });
});
