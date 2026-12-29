import type { CouncilSummary, ModelRef, ProviderEntry } from "@chorus/core";

import { firstModelRef, planModeToolIds, readyTools } from "@/features/models/modelAvailability";

/** Who sits on one council: chosen when it starts, never saved as a setting. */
export interface CouncilSeats {
  /** In order: a debate takes the first two. */
  voices: ModelRef[];
  chair: ModelRef | null;
  /** Fugu's verifier; other formats leave it out. */
  verifier: ModelRef | null;
}

/** The most voices a council takes, as the server allows. */
export const MAX_VOICES = 8;

/** The server seats at most this many voices when it picks them itself. */
const DEFAULT_VOICE_CAP = 3;

/** The server's own rule: the first voice on another tool than the chair, else the second voice. */
export function defaultVerifier(
  voices: readonly ModelRef[],
  chair: ModelRef | null,
): ModelRef | null {
  if (chair === null) return voices[0] ?? null;
  return voices.find((voice) => voice.profileId !== chair.profileId) ?? voices[1] ?? chair;
}

/**
 * A first council from the ready tools that can answer read-only: one voice on each of three tools,
 * Claude Code first; the first voice chairs, as the server would seat it.
 */
export function defaultCouncilSeats(providers: readonly ProviderEntry[]): CouncilSeats {
  const planTools = new Set(planModeToolIds(providers));
  const ready = readyTools(providers).filter((entry) => planTools.has(entry.profile.id));
  const ordered = [
    ...ready.filter((entry) => entry.profile.kind === "claude"),
    ...ready.filter((entry) => entry.profile.kind !== "claude"),
  ];
  const voices = ordered
    .flatMap((entry) => {
      const ref = firstModelRef(entry);
      return ref === null ? [] : [ref];
    })
    .slice(0, DEFAULT_VOICE_CAP);
  const chair = voices[0] ?? null;
  return { voices, chair, verifier: defaultVerifier(voices, chair) };
}

/** The seats a past council sat, to start the next one from. */
export function seatsFromCouncil(council: Pick<CouncilSummary, "seats">): CouncilSeats {
  const voices = council.seats.filter((seat) => seat.role === "voice").map((seat) => seat.model);
  const chair = council.seats.find((seat) => seat.role === "chair")?.model ?? voices[0] ?? null;
  const verifier = council.seats.find((seat) => seat.role === "verifier")?.model;
  return { voices, chair, verifier: verifier ?? defaultVerifier(voices, chair) };
}

/** Where a new council starts: the newest council's seats, else the ready tools. */
export function initialCouncilSeats(
  councils: readonly CouncilSummary[],
  providers: readonly ProviderEntry[],
): CouncilSeats {
  const newest = [...councils].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const seats = newest === undefined ? null : seatsFromCouncil(newest);
  return seats !== null && seats.voices.length >= 2 ? seats : defaultCouncilSeats(providers);
}
