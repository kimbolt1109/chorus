import type { ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoProviders } from "@/features/models/modelPicker.fixtures";

import type { CouncilSeats } from "./councilSeats";
import { councilSeatsBlocker, councilSummary, seatParams, seatPlanFor } from "./councilStart";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };
const AGY = { profileId: "agy", model: "gemini-4-neon-high" };
const OPENCODE = { profileId: "opencode", model: "opencode-go/kimi-k2.5" };

const SEATS: CouncilSeats = { voices: [CLAUDE, CODEX, OPENCODE], chair: CLAUDE, verifier: AGY };

function changed(id: string, change: (entry: ProviderEntry) => ProviderEntry): ProviderEntry[] {
  return demoProviders().map((entry) => (entry.profile.id === id ? change(entry) : entry));
}

describe("councilSeatsBlocker", () => {
  const providers = demoProviders();

  it("lets a council with two answering voices and a chair start", () => {
    expect(councilSeatsBlocker(SEATS, "council", providers)).toBeNull();
    expect(councilSeatsBlocker(SEATS, "fugu", providers)).toBeNull();
  });

  it("needs two voices and a chair, and a verifier for Fugu", () => {
    expect(councilSeatsBlocker({ ...SEATS, voices: [CLAUDE] }, "council", providers)).toBe(
      "Add at least two voices.",
    );
    expect(councilSeatsBlocker({ ...SEATS, chair: null }, "council", providers)).toBe(
      "Choose a chair.",
    );
    expect(councilSeatsBlocker({ ...SEATS, verifier: null }, "fugu", providers)).toBe(
      "Choose a verifier.",
    );
    expect(councilSeatsBlocker({ ...SEATS, verifier: null }, "council", providers)).toBeNull();
  });

  it("names the seat whose tool cannot answer", () => {
    const opencodeOff = changed("opencode", (entry) => ({
      ...entry,
      profile: { ...entry.profile, enabled: false },
    }));
    expect(councilSeatsBlocker(SEATS, "council", opencodeOff)).toBe(
      "Voice 3 can't answer: OpenCode is turned off.",
    );
    expect(councilSeatsBlocker(SEATS, "debate", opencodeOff)).toBeNull();

    const agyNoPlan = changed("agy", (entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities, permissionModes: ["ask"] },
    }));
    expect(councilSeatsBlocker(SEATS, "fugu", agyNoPlan)).toBe(
      "The verifier can't answer read-only: Antigravity has no Plan mode.",
    );
  });
});

describe("seatParams and seatPlanFor", () => {
  it("sends every voice, the chair, and the verifier only for Fugu", () => {
    expect(seatParams(SEATS, "council")).toEqual({
      voices: [{ model: CLAUDE }, { model: CODEX }, { model: OPENCODE }],
      chair: CLAUDE,
    });
    expect(seatParams(SEATS, "fugu")).toMatchObject({ verifier: AGY });
  });

  it("plans the seats a format fills: two voices for a debate, a thinker and verifier for Fugu", () => {
    expect(seatPlanFor(SEATS, "debate")).toEqual({
      voices: [CLAUDE, CODEX],
      chair: CLAUDE,
      thinker: null,
      verifier: null,
    });
    expect(seatPlanFor(SEATS, "fugu")).toEqual({
      voices: [CLAUDE, CODEX, OPENCODE],
      chair: CLAUDE,
      thinker: CLAUDE,
      verifier: AGY,
    });
    expect(seatPlanFor({ ...SEATS, chair: null }, "council")).toBeNull();
  });
});

describe("councilSummary", () => {
  it("counts the voices and names the chair", () => {
    expect(councilSummary(SEATS, demoProviders())).toBe("3 voices · chair Opus 5.5");
    expect(councilSummary({ voices: [], chair: null, verifier: null }, demoProviders())).toBe(
      "No voices yet",
    );
  });
});
