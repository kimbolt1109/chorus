import {
  type DotSpriteId,
  type Group,
  type GroupReadiness,
  type Preferences,
  type ProviderEntry,
  type Seat,
  type Strength,
} from "@chorus/core";

import {
  SEAT_LABELS,
  SEATS,
  STRENGTH_LABELS,
  uniqueGroupName,
} from "@/features/settings/groupsModel";

import { describeAssignee } from "./assignees";

/** What a saved suggestion is called; a second one becomes "Chief's suggestion 2" and so on. */
export const SUGGESTED_TEAM_NAME = "Chief's suggestion";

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

export interface TeamIds {
  groupId: string;
  memberId(): string;
}

/** One row per member, the lead first, each with its seats in the order Settings shows them. */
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

/** True when a saved group has the same models, strengths and seats as the suggestion. */
export function isSameTeam(saved: Group, suggestion: Group): boolean {
  return teamKey(saved) === teamKey(suggestion);
}

function teamKey(group: Group): string {
  return group.members
    .map((member) =>
      [
        member.ref.profileId,
        member.ref.model,
        member.ref.effort ?? "",
        member.strength,
        [...member.seats].sort().join("+"),
      ].join("|"),
    )
    .sort()
    .join("\n");
}

/** The saved group that already matches the suggestion, if there is one. */
export function findSameTeam(groups: readonly Group[], suggestion: Group): Group | undefined {
  return groups.find((saved) => isSameTeam(saved, suggestion));
}

/** The suggestion as a group of its own: fresh ids, and a name no saved group already has. */
export function toSavedGroup(suggestion: Group, groups: readonly Group[], ids: TeamIds): Group {
  return {
    ...suggestion,
    id: ids.groupId,
    name: uniqueGroupName(groups, SUGGESTED_TEAM_NAME),
    members: suggestion.members.map((member) => ({ ...member, id: ids.memberId() })),
  };
}

/** `groups` with `next` in place of the group that has its id, or added when none does. */
export function withGroup(groups: readonly Group[], next: Group): Group[] {
  return groups.some((group) => group.id === next.id)
    ? groups.map((group) => (group.id === next.id ? next : group))
    : [...groups, next];
}

/** The `preferences.update` patch that saves `next` and makes it the default group. */
export function teamPatch(
  groups: readonly Group[],
  next: Group,
): Pick<Preferences, "groups" | "defaultGroupId"> {
  return { groups: withGroup(groups, next), defaultGroupId: next.id };
}
