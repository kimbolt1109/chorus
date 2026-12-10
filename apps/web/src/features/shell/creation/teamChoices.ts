import {
  compileGroup,
  describeGroup,
  type Group,
  type Preferences,
  type ProviderEntry,
  type TeamOptions,
} from "@chorus/core";

export interface TeamChoice {
  id: string;
  label: string;
  /** The saved group, or null for "Team defaults": the routing table in preferences. */
  group: Group | null;
  /** Why this group cannot run a team right now, in one sentence. */
  reason: string | null;
}

const DEFAULTS_CHOICE: TeamChoice = {
  id: "team-defaults",
  label: "Team defaults",
  group: null,
  reason: null,
};

/**
 * The teams a new run can use: the default group first, the other groups in saved order, then
 * "Team defaults" (today's routing table). Each group carries the reason it cannot run, if any.
 */
export function teamChoices(
  preferences: Preferences,
  providers: readonly ProviderEntry[],
): TeamChoice[] {
  const defaultGroup = preferences.groups.find((group) => group.id === preferences.defaultGroupId);
  const ordered = [
    ...(defaultGroup === undefined ? [] : [defaultGroup]),
    ...preferences.groups.filter((group) => group.id !== defaultGroup?.id),
  ];
  return [
    ...ordered.map(
      (group): TeamChoice => ({
        id: group.id,
        label: group.name,
        group,
        reason: describeGroup(group, providers).teamReason,
      }),
    ),
    DEFAULTS_CHOICE,
  ];
}

/** Where the picker starts: the first group that can run, else "Team defaults". */
export function initialTeamChoice(choices: readonly TeamChoice[]): TeamChoice {
  return (
    choices.find((choice) => choice.group !== null && choice.reason === null) ??
    choices.find((choice) => choice.group === null) ??
    DEFAULTS_CHOICE
  );
}

/**
 * The options a run starts with for a choice: a compiled group, keeping the check command from
 * the team defaults; the defaults unchanged for "Team defaults". A null defaults (none saved
 * yet) keeps the compiled check command, which is null.
 */
export function teamOptionsFor(
  choice: TeamChoice,
  defaults: TeamOptions | null,
): TeamOptions | null {
  if (choice.group === null) return defaults;
  return { ...compileGroup(choice.group), checkCommand: defaults?.checkCommand ?? null };
}
