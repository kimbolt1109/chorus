import type { Council, CouncilSeat, ModelRef, ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoProviders } from "@/features/models/modelPicker.fixtures";

import {
  defaultCouncilSeats,
  defaultVerifier,
  initialCouncilSeats,
  seatsFromCouncil,
} from "./councilSeats";
import { councilFixture } from "./council.fixtures";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };
const AGY = { profileId: "agy", model: "gemini-4-neon-high" };

function seat(role: CouncilSeat["role"], model: ModelRef, label: string = role): CouncilSeat {
  return {
    seatId: `seat-${label}`,
    label,
    role,
    model,
    lens: null,
    threadId: null,
    status: "done",
    absentReason: null,
  };
}

function council(id: string, createdAt: string, seats: CouncilSeat[]): Council {
  return { ...councilFixture("wal"), id, createdAt, seats };
}

describe("defaultVerifier", () => {
  it("picks the first voice on another tool than the chair, as the server does", () => {
    expect(defaultVerifier([CLAUDE, CODEX, AGY], CLAUDE)).toEqual(CODEX);
    expect(defaultVerifier([CLAUDE, { ...CLAUDE, model: "sonnet" }], CLAUDE)).toEqual({
      ...CLAUDE,
      model: "sonnet",
    });
    expect(defaultVerifier([CLAUDE], CLAUDE)).toEqual(CLAUDE);
    expect(defaultVerifier([], null)).toBeNull();
  });
});

describe("defaultCouncilSeats", () => {
  it("seats three ready tools with Plan mode, Claude first, and lets the first voice chair", () => {
    const seats = defaultCouncilSeats(demoProviders());
    expect(seats.voices.map((ref) => ref.profileId)).toEqual(["claude", "codex", "agy"]);
    expect(seats.chair?.profileId).toBe("claude");
    expect(seats.verifier?.profileId).toBe("codex");
  });

  it("leaves out tools that are off or cannot answer read-only", () => {
    const providers = demoProviders().map((entry): ProviderEntry => {
      if (entry.profile.id === "codex")
        return { ...entry, profile: { ...entry.profile, enabled: false } };
      if (entry.profile.id === "agy") {
        return { ...entry, capabilities: { ...entry.capabilities, permissionModes: ["ask"] } };
      }
      return entry;
    });
    expect(defaultCouncilSeats(providers).voices.map((ref) => ref.profileId)).toEqual([
      "claude",
      "opencode",
    ]);
  });
});

describe("seatsFromCouncil and initialCouncilSeats", () => {
  const fugu = council("fugu", "2026-12-12T09:00:00Z", [
    seat("thinker", CLAUDE),
    seat("voice", CODEX, "A"),
    seat("voice", AGY, "B"),
    seat("verifier", AGY),
    seat("chair", CLAUDE),
  ]);

  it("reads the voices, the chair and the verifier a past council sat", () => {
    expect(seatsFromCouncil(fugu)).toEqual({ voices: [CODEX, AGY], chair: CLAUDE, verifier: AGY });
  });

  it("keeps every voice of the last council, however many it had", () => {
    const labels = ["A", "B", "C", "D", "E"];
    const five = council("five", "2026-12-13T09:00:00Z", [
      ...labels.map((label) => seat("voice", { ...CLAUDE, model: label }, label)),
      seat("chair", CLAUDE),
    ]);
    expect(initialCouncilSeats([five], demoProviders()).voices).toHaveLength(5);
  });

  it("works out a verifier for a council that had none", () => {
    const plain = council("plain", "2026-12-12T09:00:00Z", [
      seat("voice", CLAUDE, "A"),
      seat("voice", CODEX, "B"),
      seat("chair", CLAUDE),
    ]);
    expect(seatsFromCouncil(plain).verifier).toEqual(CODEX);
  });

  it("starts from the newest council, or from the ready tools when there is none", () => {
    const older = council("older", "2026-12-01T09:00:00Z", [
      seat("voice", AGY, "A"),
      seat("voice", CLAUDE, "B"),
      seat("chair", AGY),
    ]);
    expect(initialCouncilSeats([older, fugu], demoProviders()).chair).toEqual(CLAUDE);
    expect(initialCouncilSeats([], demoProviders())).toEqual(defaultCouncilSeats(demoProviders()));
  });
});
