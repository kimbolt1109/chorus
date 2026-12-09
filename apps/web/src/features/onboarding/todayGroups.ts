import { describeGroup, type Group, type ProviderEntry } from "@chorus/core";

import { groupSummary } from "@/features/council/councilPlan";
import { modelLabel } from "@/features/council/councilView";

import type { TodayMode } from "./todayComposerModel";

/** The two modes that run a saved group. */
export type GroupedMode = Exclude<TodayMode, "solo">;

export interface GroupRow {
  group: Group;
  ready: boolean;
  /** Why the group cannot run this mode; null when it can. */
  reason: string | null;
}

/** Every saved group with whether it can run `mode` on the providers that are available now. */
export function groupRows(
  groups: readonly Group[],
  mode: GroupedMode,
  providers: readonly ProviderEntry[],
): GroupRow[] {
  return groups.map((group) => {
    const readiness = describeGroup(group, providers);
    return mode === "team"
      ? { group, ready: readiness.canRunTeam, reason: readiness.teamReason }
      : { group, ready: readiness.canRunCouncil, reason: readiness.councilReason };
  });
}

/** The group a send would use: the owner's pick, else the default group, else the first ready one. */
export function pickGroupRow(
  rows: readonly GroupRow[],
  defaultGroupId: string | null,
  choiceId: string | null,
): GroupRow | undefined {
  return (
    rows.find((row) => row.ready && row.group.id === choiceId) ??
    rows.find((row) => row.ready && row.group.id === defaultGroupId) ??
    rows.find((row) => row.ready)
  );
}

/** The line under a group's name in the picker: why it cannot run, or who sits in it. */
export function groupSub(
  row: GroupRow,
  mode: GroupedMode,
  providers: readonly ProviderEntry[],
): string {
  if (!row.ready) return row.reason ?? "This group cannot run here.";
  if (mode === "council") return groupSummary(row.group, "council", providers);
  const lead =
    row.group.members.find((member) => member.seats.includes("lead")) ?? row.group.members[0];
  const count = row.group.members.length;
  const size = `${count} ${count === 1 ? "model" : "models"}`;
  return lead === undefined ? size : `Lead ${modelLabel(lead.ref, providers)} · ${size}`;
}
