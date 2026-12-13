import type { CouncilFormat, CouncilStartParams, ModelRef, ProviderEntry } from "@chorus/core";

import { modelIssue, planModeToolIds } from "@/features/models/modelAvailability";

import type { SeatPlan } from "./councilPlan";
import type { CouncilSeats } from "./councilSeats";
import { modelLabel } from "./councilView";

function voicesFor(seats: CouncilSeats, format: CouncilFormat): ModelRef[] {
  return format === "debate" ? seats.voices.slice(0, 2) : [...seats.voices];
}

/** Why the council cannot start with these seats, in one sentence; null when it can. */
export function councilSeatsBlocker(
  seats: CouncilSeats,
  format: CouncilFormat,
  providers: readonly ProviderEntry[],
): string | null {
  if (seats.voices.length < 2) return "Add at least two voices.";
  if (seats.chair === null) return "Choose a chair.";
  if (format === "fugu" && seats.verifier === null) return "Choose a verifier.";
  const named: [string, ModelRef][] = [
    ...voicesFor(seats, format).map((ref, index): [string, ModelRef] => [
      `Voice ${index + 1}`,
      ref,
    ]),
    ["The chair", seats.chair],
    ...(format === "fugu" && seats.verifier !== null
      ? [["The verifier", seats.verifier] as [string, ModelRef]]
      : []),
  ];
  const readOnly = new Set(planModeToolIds(providers));
  for (const [name, ref] of named) {
    const issue = modelIssue(ref, providers);
    if (issue !== null) return `${name} can't answer: ${issue}.`;
    if (!readOnly.has(ref.profileId)) {
      const label = providers.find((entry) => entry.profile.id === ref.profileId)?.profile.label;
      return `${name} can't answer read-only: ${label ?? ref.profileId} has no Plan mode.`;
    }
  }
  return null;
}

/** The seats a format fills, for the estimate of turns each tool will spend. */
export function seatPlanFor(seats: CouncilSeats, format: CouncilFormat): SeatPlan | null {
  if (seats.chair === null || seats.voices.length < 2) return null;
  return {
    voices: voicesFor(seats, format),
    chair: seats.chair,
    thinker: format === "fugu" ? seats.chair : null,
    verifier: format === "fugu" ? seats.verifier : null,
  };
}

/** What `councils.start` takes for these seats; the server makes a debate of the first two voices. */
export function seatParams(
  seats: CouncilSeats,
  format: CouncilFormat,
): Pick<CouncilStartParams, "voices" | "chair" | "verifier"> {
  return {
    voices: seats.voices.map((model) => ({ model })),
    ...(seats.chair === null ? {} : { chair: seats.chair }),
    ...(format === "fugu" && seats.verifier !== null ? { verifier: seats.verifier } : {}),
  };
}

/** The seats in a few words, for the home composer's pill. */
export function councilSummary(seats: CouncilSeats, providers: readonly ProviderEntry[]): string {
  if (seats.voices.length === 0) return "No voices yet";
  const count = `${seats.voices.length} ${seats.voices.length === 1 ? "voice" : "voices"}`;
  return seats.chair === null ? count : `${count} · chair ${modelLabel(seats.chair, providers)}`;
}
