import type {
  DotSpriteId,
  Group,
  GroupReadiness,
  ProviderEntry,
  Seat,
  Strength,
} from "@chorus/core";

import { describeAssignee } from "./assignees";

/** Seats in the order a row lists them: the lead first. */
const SEATS: readonly Seat[] = ["lead", "builder", "reviewer", "judge", "voice"];
const SEAT_LABELS: Record<Seat, string> = {
  lead: "Lead",
  builder: "Builder",
  reviewer: "Reviewer",
  judge: "Judge",
  voice: "Voice",
};
const STRENGTH_LABELS: Record<Strength, string> = {
  heavy: "Heavy",
  standard: "Standard",
  light: "Light",
};

export interface SuggestedSeat {
  seat: Seat;
  label: string;
}

export interface SuggestedRow {
  key: string;
  sprite: DotSpriteId;
  model: string;
  provider: string;
  /** "high" when the member runs at a set effort, else null. */
  effort: string | null;
  seats: SuggestedSeat[];
  strength: Strength;
  strengthLabel: string;
}

/** One row per member, the lead first, each with its seats in lead-first order. */
export function suggestedRows(group: Group, providers: readonly ProviderEntry[]): SuggestedRow[] {
  const rows = group.members.map((member, order) => {
    const assignee = describeAssignee(member.ref, providers);
    const seats = SEATS.filter((seat) => member.seats.includes(seat));
    const row: SuggestedRow = {
      key: member.id,
      sprite: assignee?.sprite ?? "custom",
      model: assignee?.model ?? member.ref.model,
      provider: assignee?.provider ?? member.ref.profileId,
      effort: member.ref.effort ?? null,
      seats: seats.map((seat) => ({ seat, label: SEAT_LABELS[seat] })),
      strength: member.strength,
      strengthLabel: STRENGTH_LABELS[member.strength],
    };
    const first = seats[0];
    return { row, order, rank: first === undefined ? SEATS.length : SEATS.indexOf(first) };
  });
  return rows.sort((a, b) => a.rank - b.rank || a.order - b.order).map(({ row }) => row);
}

const MODES = [
  { subject: "a team run", pick: (r: GroupReadiness) => [r.canRunTeam, r.teamReason] as const },
  {
    subject: "a council",
    pick: (r: GroupReadiness) => [r.canRunCouncil, r.councilReason] as const,
  },
  { subject: "fugu", pick: (r: GroupReadiness) => [r.canRunFugu, r.fuguReason] as const },
];

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What the suggested group can run, in one line: "Ready for a team run and a council. Fugu
 * needs at least two available voice models." The reasons are the ones `describeGroup` gives;
 * modes that share a reason are said once.
 */
export function readinessSentence(readiness: GroupReadiness): string {
  const ready: string[] = [];
  const blocked = new Map<string, string[]>();
  for (const mode of MODES) {
    const [canRun, reason] = mode.pick(readiness);
    if (canRun) ready.push(mode.subject);
    else if (reason !== null) blocked.set(reason, [...(blocked.get(reason) ?? []), mode.subject]);
  }
  const parts = [ready.length > 0 ? `Ready for ${joinWords(ready)}.` : "Not ready to run yet."];
  for (const [reason, subjects] of blocked) {
    const subject = capitalize(joinWords(subjects));
    parts.push(
      reason.startsWith("Needs ")
        ? `${subject} ${subjects.length === 1 ? "needs" : "need"} ${reason.slice("Needs ".length)}`
        : `${subject}: ${reason}`,
    );
  }
  return parts.join(" ");
}
