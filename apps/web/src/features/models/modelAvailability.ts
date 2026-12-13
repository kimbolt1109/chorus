import type { ModelRef, ProviderEntry } from "@chorus/core";

/** Why a model cannot take part right now, in a few plain words; null when it can. */
export function modelIssue(ref: ModelRef, providers: readonly ProviderEntry[]): string | null {
  const entry = providers.find((candidate) => candidate.profile.id === ref.profileId);
  if (entry === undefined) return "its tool is not set up";
  const label = entry.profile.label;
  if (!entry.profile.enabled) return `${label} is turned off`;
  if (entry.status !== null && !entry.status.installed) return `${label} is not installed`;
  if (entry.status !== null && entry.status.signedIn === "no") return `${label} is not signed in`;
  return null;
}

/**
 * The tools that can answer read-only (Plan mode), turned-off ones included so a picker can offer
 * to turn them on. A team lead and every council seat need one.
 */
export function planModeToolIds(providers: readonly ProviderEntry[]): string[] {
  return providers
    .filter((entry) => entry.capabilities.permissionModes.includes("plan"))
    .map((entry) => entry.profile.id);
}

/** The tools that can review a builder: Plan mode, and never the Replay test tool. */
export function reviewerToolIds(providers: readonly ProviderEntry[]): string[] {
  return planModeToolIds(providers).filter(
    (id) => providers.find((entry) => entry.profile.id === id)?.profile.kind !== "replay",
  );
}

/** Tools that are on, not known to be missing or signed out, and list a model; Replay only alone. */
export function readyTools(providers: readonly ProviderEntry[]): ProviderEntry[] {
  const ready = providers.filter(
    (entry) =>
      (entry.status?.models.length ?? 0) > 0 &&
      modelIssue({ profileId: entry.profile.id, model: "" }, providers) === null,
  );
  const real = ready.filter((entry) => entry.profile.kind !== "replay");
  return real.length > 0 ? real : ready;
}

/** A tool's first listed model, with that model's default effort; null before it lists any. */
export function firstModelRef(entry: ProviderEntry): ModelRef | null {
  const model = entry.status?.models[0];
  if (model === undefined) return null;
  return model.defaultEffort === undefined
    ? { profileId: entry.profile.id, model: model.id }
    : { profileId: entry.profile.id, model: model.id, effort: model.defaultEffort };
}
