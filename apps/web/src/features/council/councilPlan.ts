import {
  DOT_SPRITES,
  resolveDotSpriteId,
  type CouncilFormat,
  type ModelRef,
  type ProviderEntry,
} from "@chorus/core";

/** The seats a council fills, as the server seats them when it starts. */
export interface SeatPlan {
  voices: ModelRef[];
  chair: ModelRef;
  thinker: ModelRef | null;
  verifier: ModelRef | null;
}

/**
 * Turns per tool for one pass: each voice answers once and, outside a quick poll or a debate,
 * checks the others once; the chair writes the decision; Fugu adds a thinker and a verifier.
 * Fugu repeats the pass when verification fails, so the figure is the least it will use.
 */
export function turnsByProfile(plan: SeatPlan, format: CouncilFormat): Map<string, number> {
  const turns = new Map<string, number>();
  const add = (ref: ModelRef | null, count: number) => {
    if (ref !== null) turns.set(ref.profileId, (turns.get(ref.profileId) ?? 0) + count);
  };
  const perVoice = format === "quick_poll" ? 1 : 2;
  for (const voice of plan.voices) add(voice, perVoice);
  add(plan.thinker, 1);
  add(plan.verifier, 1);
  add(plan.chair, 1);
  return turns;
}

export interface LimitRow {
  profileId: string;
  label: string;
  turns: number;
  percent: number | null;
}

export function limitRows(
  plan: SeatPlan,
  format: CouncilFormat,
  providers: readonly ProviderEntry[],
): LimitRow[] {
  return [...turnsByProfile(plan, format)].map(([profileId, turns]) => {
    const entry = providers.find((candidate) => candidate.profile.id === profileId);
    const windows = entry?.quota?.windows ?? [];
    return {
      profileId,
      label:
        entry?.profile.label ?? DOT_SPRITES[resolveDotSpriteId(profileId, null, profileId)].label,
      turns,
      percent:
        windows.length === 0 ? null : Math.round(Math.max(...windows.map((w) => w.usedPercent))),
    };
  });
}
