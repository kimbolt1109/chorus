import {
  dotSpriteForProfile,
  isDotSpriteId,
  resolveDotSpriteId,
  type DotSpriteId,
  type ModelRef,
  type ModelScorecardEntry,
  type ProviderEntry,
} from "@chorus/core";

/** Models shown in the scorecard block. */
export const SCORECARD_ROWS = 5;

export interface Assignee {
  sprite: DotSpriteId;
  model: string;
  provider: string;
}

export interface ScorecardRow {
  key: string;
  sprite: DotSpriteId;
  model: string;
  provider: string;
  tasks: number;
  percent: number;
  averageScore: string;
}

/** The sprite a connector is drawn with; an id this build does not know falls back to custom. */
export function connectorSprite(sprite: string): DotSpriteId {
  return isDotSpriteId(sprite) ? sprite : "custom";
}

export function spriteForProfile(
  profileId: string,
  providers: readonly ProviderEntry[],
): DotSpriteId {
  const entry = providers.find((candidate) => candidate.profile.id === profileId);
  return entry === undefined
    ? resolveDotSpriteId(profileId, null, profileId)
    : dotSpriteForProfile(entry.profile).sprite;
}

/** Who a handoff went to: the model's label and its provider's, from the shell's provider list. */
export function describeAssignee(
  ref: ModelRef | null,
  providers: readonly ProviderEntry[],
): Assignee | null {
  if (ref === null) return null;
  const entry = providers.find((candidate) => candidate.profile.id === ref.profileId);
  const model =
    entry?.status?.models.find((candidate) => candidate.id === ref.model)?.label ?? ref.model;
  return {
    sprite: spriteForProfile(ref.profileId, providers),
    model,
    provider: entry?.profile.label ?? ref.profileId,
  };
}

/** The first `limit` scorecard entries as rows; the server already ranks them. */
export function scorecardRows(
  entries: readonly ModelScorecardEntry[],
  providers: readonly ProviderEntry[],
  limit = SCORECARD_ROWS,
): ScorecardRow[] {
  return entries.slice(0, limit).map((entry) => {
    const assignee = describeAssignee(
      { profileId: entry.profileId, model: entry.model },
      providers,
    );
    return {
      key: `${entry.profileId}/${entry.model}`,
      sprite: assignee?.sprite ?? "custom",
      model: assignee?.model ?? entry.model,
      provider: assignee?.provider ?? entry.profileId,
      tasks: entry.tasksCompleted,
      percent: Math.round(entry.firstPassRate * 100),
      averageScore: entry.averageScore.toFixed(1),
    };
  });
}
