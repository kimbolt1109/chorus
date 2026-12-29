import type { Group, ModelRef, Preferences, ProviderEntry } from "@chorus/core";

import type { CouncilModelResolver } from "./councilPorts.js";

export interface PreferencesModelResolverDeps {
  /** Read on every call, so a group saved in Settings is found by the next council. */
  readonly preferences: () => Pick<Preferences, "groups" | "defaultGroupId">;
  readonly providerEntries: () => readonly ProviderEntry[];
}

/**
 * Finds a council's groups in the saved preferences and, when no group applies, the models the
 * signed-in provider profiles offer. Models alternate between profiles, so the first few seats of
 * a council come from different accounts instead of five models of one.
 */
export class PreferencesCouncilModelResolver implements CouncilModelResolver {
  constructor(private readonly deps: PreferencesModelResolverDeps) {}

  getGroup(groupId: string): Group | null {
    return this.listGroups().find((group) => group.id === groupId) ?? null;
  }

  getDefaultGroup(): Group | null {
    const { defaultGroupId } = this.deps.preferences();
    return defaultGroupId === null ? null : this.getGroup(defaultGroupId);
  }

  listGroups(): Group[] {
    return [...this.deps.preferences().groups];
  }

  listAvailableModels(): ModelRef[] {
    const perProfile = withoutReplay(this.deps.providerEntries().filter(canRunCouncilTurns)).map(
      (entry) => (entry.status?.models ?? []).map((info) => toModelRef(entry, info)),
    );
    const alternated: ModelRef[] = [];
    const longest = Math.max(0, ...perProfile.map((models) => models.length));
    for (let index = 0; index < longest; index += 1) {
      for (const models of perProfile) {
        const model = models[index];
        if (model !== undefined) alternated.push(model);
      }
    }
    return alternated;
  }
}

/** Enabled, installed, not known to be signed out, and able to run a read-only Plan-mode turn. */
function canRunCouncilTurns(entry: ProviderEntry): boolean {
  return (
    entry.profile.enabled &&
    entry.status !== null &&
    entry.status.installed &&
    entry.status.signedIn !== "no" &&
    entry.capabilities.permissionModes.includes("plan")
  );
}

/** Leaves out the Replay test tool, which has no answer to give, unless no real tool can answer. */
function withoutReplay(entries: readonly ProviderEntry[]): readonly ProviderEntry[] {
  const real = entries.filter(
    (entry) => entry.profile.kind !== "replay" && (entry.status?.models.length ?? 0) > 0,
  );
  return real.length > 0 ? real : entries;
}

function toModelRef(
  entry: ProviderEntry,
  info: NonNullable<ProviderEntry["status"]>["models"][number],
): ModelRef {
  return {
    profileId: entry.profile.id,
    model: info.id,
    ...(info.defaultEffort === undefined ? {} : { effort: info.defaultEffort }),
  };
}
