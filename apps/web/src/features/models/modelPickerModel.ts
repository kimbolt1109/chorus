import type {
  Effort,
  ModelSelection,
  ModelUse,
  ProviderEntry,
  ProviderProfile,
} from "@chorus/core";

/** One model on one profile: the unit the picker lists, searches, stars and selects. */
export interface PickerModel {
  key: string;
  profile: ProviderProfile;
  id: string;
  label: string;
  efforts: readonly Effort[];
  defaultEffort: Effort | undefined;
  /** The vendor id a long catalogue files the model under (OpenCode); undefined for a flat list. */
  groupId: string | undefined;
  groupLabel: string | undefined;
  /** False only for a model in a vendor the CLI holds no credential for. */
  connected: boolean;
}

export function modelKey(profileId: string, modelId: string): string {
  return `${profileId}\u0001${modelId}`;
}

export function modelUseKey(use: ModelUse): string {
  return modelKey(use.profileId, use.model);
}

/** Every enabled profile's models, one row each, vendors that are connected first. */
export function listPickerModels(
  providers: readonly ProviderEntry[] | undefined,
  profileIds?: readonly string[],
): PickerModel[] {
  const models: PickerModel[] = [];
  for (const entry of providers ?? []) {
    if (!entry.profile.enabled) continue;
    if (profileIds !== undefined && !profileIds.includes(entry.profile.id)) continue;
    const groups = entry.status?.groups ?? [];
    const known = new Map(groups.map((group) => [group.id, group]));
    const order = new Map<string, number>();
    groups.forEach((group, index) => order.set(group.id, group.connected ? index : 1000 + index));
    const batch: { model: PickerModel; rank: number }[] = [];
    for (const info of entry.status?.models ?? []) {
      const group = info.group === undefined ? undefined : known.get(info.group);
      if (info.group !== undefined && !order.has(info.group)) {
        order.set(info.group, 500 + order.size);
      }
      batch.push({
        rank: info.group === undefined ? -1 : (order.get(info.group) ?? 0),
        model: {
          key: modelKey(entry.profile.id, info.id),
          profile: entry.profile,
          id: info.id,
          label: info.label || info.id,
          efforts: info.efforts,
          defaultEffort: info.defaultEffort,
          groupId: info.group,
          groupLabel: info.group === undefined ? undefined : (group?.label ?? info.group),
          connected: group?.connected ?? true,
        },
      });
    }
    batch.sort((a, b) => a.rank - b.rank);
    for (const { model } of batch) models.push(model);
  }
  return models;
}

/** The Replay test tool never earns a row of its own: it only answers scripted turns. */
function offersRealModels(entry: ProviderEntry): boolean {
  return entry.profile.kind !== "replay";
}

function allowed(entry: ProviderEntry, profileIds: readonly string[] | undefined): boolean {
  return profileIds === undefined || profileIds.includes(entry.profile.id);
}

/** Tools that are turned off, so their models are hidden until the owner turns them on. */
export function listOffTools(
  providers: readonly ProviderEntry[] | undefined,
  profileIds?: readonly string[],
): ProviderProfile[] {
  return (providers ?? [])
    .filter((entry) => !entry.profile.enabled && offersRealModels(entry))
    .filter((entry) => allowed(entry, profileIds))
    .map((entry) => entry.profile);
}

/** Tools that are on but have not answered a check yet, so their models are still on the way. */
export function listCheckingTools(
  providers: readonly ProviderEntry[] | undefined,
  profileIds?: readonly string[],
): ProviderProfile[] {
  return (providers ?? [])
    .filter((entry) => entry.profile.enabled && entry.status === null && offersRealModels(entry))
    .filter((entry) => allowed(entry, profileIds))
    .map((entry) => entry.profile);
}

/** The effort a row starts on: the current one on the current model, else the model's own default. */
export function startingEffort(
  model: PickerModel,
  current: { profileId: string; model: ModelSelection } | null,
): Effort | undefined {
  if (
    current !== null &&
    current.profileId === model.profile.id &&
    current.model.model === model.id &&
    current.model.effort !== undefined &&
    model.efforts.includes(current.model.effort)
  ) {
    return current.model.effort;
  }
  return model.profile.flavor === "opencode" ? undefined : model.defaultEffort;
}

/** OpenCode uses its own default variant when the selection has no explicit effort. */
export function effortChoices(model: PickerModel): readonly (Effort | undefined)[] {
  return model.profile.flavor === "opencode" && model.efforts.length > 0
    ? [...model.efforts, undefined]
    : model.efforts;
}

/** The next effort in a row's list, wrapping back to the first. */
export function nextEffort(model: PickerModel, current: Effort | undefined): Effort | undefined {
  const choices = effortChoices(model);
  if (choices.length === 0) return undefined;
  return choices[(choices.indexOf(current) + 1) % choices.length];
}

export function selectionFor(model: PickerModel, effort: Effort | undefined): ModelSelection {
  return effort === undefined ? { model: model.id } : { model: model.id, effort };
}
