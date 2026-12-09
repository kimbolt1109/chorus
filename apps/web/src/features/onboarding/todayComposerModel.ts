import type { ModelSelection, PermissionMode, Project, ProviderEntry } from "@chorus/core";

export type TodayMode = "solo" | "council" | "team";

export const TODAY_MODES: readonly { id: TodayMode; label: string; hint: string }[] = [
  { id: "solo", label: "Solo", hint: "One agent works on it." },
  { id: "council", label: "Council", hint: "Several models answer, then a chair decides." },
  { id: "team", label: "Team", hint: "A lead plans it and a team builds it." },
];

export interface ModelChoice {
  profileId: string;
  model: ModelSelection;
}

/**
 * The project a send uses. `choice` is undefined until the owner picks, then the first project;
 * null is Scratch, which a team run cannot use because it works in a project's repository.
 */
export function resolveProject(
  projects: readonly Project[],
  choice: string | null | undefined,
  mode: TodayMode,
): Project | null {
  if (choice === null && mode !== "team") return null;
  const chosen = choice == null ? undefined : projects.find((project) => project.id === choice);
  return chosen ?? projects[0] ?? null;
}

/** The tool and model a new thread starts with, picked the way the New thread dialog picks them. */
export function defaultModelChoice(
  providers: readonly ProviderEntry[],
  project: Project | null,
  preferredProfileId: string | null,
): ModelChoice | null {
  const enabled = providers.filter(({ profile }) => profile.enabled);
  const entry =
    [project?.defaultModel?.profileId, preferredProfileId].flatMap((id) =>
      enabled.filter(({ profile }) => profile.id === id),
    )[0] ??
    enabled.find(({ status }) => status?.installed && status.signedIn !== "no") ??
    enabled[0];
  if (entry === undefined) return null;
  const preset =
    project?.defaultModel?.profileId === entry.profile.id ? project.defaultModel : null;
  const model = preset?.model ?? entry.status?.models[0]?.id;
  if (model === undefined) return null;
  return {
    profileId: entry.profile.id,
    model: preset?.effort === undefined ? { model } : { model, effort: preset.effort },
  };
}

/** The permission mode a new thread starts in: the project's, else the owner's, among the tool's. */
export function soloPermissionMode(
  entry: ProviderEntry | undefined,
  project: Project | null,
  preferred: PermissionMode,
): PermissionMode | undefined {
  const modes = entry?.capabilities.permissionModes;
  if (modes === undefined) return undefined;
  return (
    [project?.defaultMode, preferred, "ask" as const].find(
      (candidate) => candidate !== undefined && modes.includes(candidate),
    ) ?? modes[0]
  );
}
