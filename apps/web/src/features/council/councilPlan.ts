import {
  describeGroup,
  DOT_SPRITES,
  resolveDotSpriteId,
  type CouncilFormat,
  type Group,
  type GroupMember,
  type ModelRef,
  type ProviderEntry,
} from "@chorus/core";

import { modelLabel } from "./councilView";

/** The seats a group would fill, worked out the way the server fills them when a council starts. */
export interface SeatPlan {
  voices: ModelRef[];
  chair: ModelRef;
  thinker: ModelRef | null;
  verifier: ModelRef | null;
}

function member(group: Group, seat: GroupMember["seats"][number]): GroupMember | undefined {
  return group.members.find((entry) => entry.seats.includes(seat));
}

export function planSeats(group: Group, format: CouncilFormat): SeatPlan | null {
  const all = group.members
    .filter((entry) => entry.seats.includes("voice"))
    .map((entry) => entry.ref);
  const voices = format === "debate" ? all.slice(0, 2) : all;
  if (voices.length < 2) return null;
  const chair = (member(group, "lead") ?? member(group, "judge") ?? group.members[0])?.ref;
  if (chair === undefined) return null;
  let verifier: ModelRef | null = null;
  if (format === "fugu") {
    verifier =
      group.members.find(
        (entry) =>
          (entry.seats.includes("reviewer") || entry.seats.includes("judge")) &&
          entry.ref.profileId !== chair.profileId,
      )?.ref ??
      (member(group, "reviewer") ?? member(group, "judge"))?.ref ??
      voices.find((voice) => voice.profileId !== chair.profileId) ??
      voices[1] ??
      chair;
  }
  return { voices, chair, thinker: format === "fugu" ? chair : null, verifier };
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

export interface GroupReadinessForFormat {
  ready: boolean;
  reason: string | null;
}

export function readinessFor(
  group: Group,
  format: CouncilFormat,
  providers: readonly ProviderEntry[],
): GroupReadinessForFormat {
  const readiness = describeGroup(group, providers);
  return format === "fugu"
    ? { ready: readiness.canRunFugu, reason: readiness.fuguReason }
    : { ready: readiness.canRunCouncil, reason: readiness.councilReason };
}

export function groupSummary(
  group: Group,
  format: CouncilFormat,
  providers: readonly ProviderEntry[],
): string {
  const plan = planSeats(group, format);
  if (plan === null) return `${group.members.length} models`;
  const parts = [`Chair ${modelLabel(plan.chair, providers)}`, `${plan.voices.length} voices`];
  if (plan.verifier !== null) parts.push(`verifier ${modelLabel(plan.verifier, providers)}`);
  return parts.join(" · ");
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
