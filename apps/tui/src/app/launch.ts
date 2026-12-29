import type {
  ModelSelection,
  PermissionMode,
  Project,
  ProviderEntry,
  ShellSnapshot,
  Thread,
} from "@chorus/core";

/** How `uriel` starts: a new thread in the folder, the last one there, or a chosen one. */
export type LaunchMode = "new" | "continue" | "resume";

export interface WorkbenchLaunch {
  /** The directory `uriel` was run from. */
  readonly cwd: string;
  readonly mode?: LaunchMode;
  /** A thread id (or unique prefix) for `--resume <id>`; absent opens the picker. */
  readonly threadId?: string;
}

/** Canonical comparison key for a directory path, matching the server's project path rules. */
export function directoryKey(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "") return "";
  if (/^[\\/]+$/.test(trimmed)) return trimmed[0] ?? "/";
  let normalized = trimmed.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(normalized)) normalized = `${normalized}/`;
  normalized = normalized.replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

/** True when `key` is `rootKey` itself or sits beneath it. */
export function isInsideDirectory(key: string, rootKey: string): boolean {
  if (key === rootKey) return true;
  if (rootKey.endsWith("/")) return key.startsWith(rootKey);
  return key.startsWith(`${rootKey}/`);
}

/**
 * The project a directory belongs to: the deepest registered project whose path contains it. A
 * directory inside a project's subfolder uses that project, the way an editor's workspace does.
 */
export function findProjectForDirectory(projects: readonly Project[], cwd: string): Project | null {
  const cwdKey = directoryKey(cwd);
  if (cwdKey === "") return null;
  let best: { project: Project; length: number } | null = null;
  for (const project of projects) {
    const key = directoryKey(project.path);
    if (key === "" || !isInsideDirectory(cwdKey, key)) continue;
    if (best === null || key.length > best.length) best = { project, length: key.length };
  }
  return best?.project ?? null;
}

/** The most recently updated thread of a project, skipping archived ones. */
export function mostRecentThread(
  threads: readonly Thread[],
  projectId: string | null,
): Thread | null {
  const candidates = threads.filter(
    (thread) => !thread.archived && (projectId === null || thread.projectId === projectId),
  );
  candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return candidates[0] ?? null;
}

/** Resolves a full thread id or a unique prefix of one; null when nothing matches or it is ambiguous. */
export function resolveThreadRef(threads: readonly Thread[], ref: string): Thread | null {
  const needle = ref.trim();
  if (needle === "") return null;
  const exact = threads.find((thread) => thread.id === needle);
  if (exact !== undefined) return exact;
  const matches = threads.filter((thread) => thread.id.startsWith(needle));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** Threads the resume picker lists: the project's threads, newest first, filtered by a query. */
export function resumeThreads(
  shell: ShellSnapshot,
  projectId: string | null,
  query = "",
): Thread[] {
  const term = query.trim().toLowerCase();
  return shell.threads
    .filter((thread) => !thread.archived && (projectId === null || thread.projectId === projectId))
    .filter(
      (thread) =>
        term === "" ||
        (thread.title || "Untitled").toLowerCase().includes(term) ||
        thread.model.model.toLowerCase().includes(term) ||
        thread.id.toLowerCase().startsWith(term),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

/** The project a thread belongs to, or null for a scratch thread or a missing project. */
export function projectForThread(shell: ShellSnapshot, thread: Thread): Project | null {
  if (thread.projectId === null) return null;
  return shell.projects.find((project) => project.id === thread.projectId) ?? null;
}

/** The folder a thread's agent works in, or null when nothing here says which. */
export function threadFolder(
  projects: readonly Project[],
  thread: Pick<Thread, "projectId" | "worktree" | "scratch" | "scratchDir">,
): string | null {
  if (thread.worktree !== null) return thread.worktree.path;
  if (thread.scratch && thread.scratchDir !== null) return thread.scratchDir;
  return projects.find(({ id }) => id === thread.projectId)?.path ?? null;
}

/**
 * Picks the provider a new thread starts with: the project's or the owner's preference when it is
 * usable, then the first enabled tool that is installed, signed in and lists models, then a tool
 * whose status is still unknown (the caller probes it), then any other real tool, and only then
 * Replay. A tool known to be missing or signed out never wins over one that works.
 */
export function chooseDefaultProvider(
  providers: readonly ProviderEntry[],
  preferredProfileId: string | null,
  project: Project | null,
): ProviderEntry | undefined {
  const enabled = providers.filter((entry) => entry.profile.enabled);
  const preferred = project?.defaultModel?.profileId ?? preferredProfileId;
  const usable = (entry: ProviderEntry | undefined): boolean =>
    entry !== undefined &&
    entry.status !== null &&
    entry.status !== undefined &&
    entry.status.installed &&
    entry.status.signedIn !== "no";
  const withModels = (entry: ProviderEntry | undefined): boolean =>
    usable(entry) && (entry?.status?.models.length ?? 0) > 0;
  const byPreference =
    preferred === null ? undefined : enabled.find((entry) => entry.profile.id === preferred);
  if (withModels(byPreference)) return byPreference;
  const working = enabled.find((entry) => entry.profile.kind !== "replay" && withModels(entry));
  if (working !== undefined) return working;
  const unknown = enabled.find((entry) => entry.profile.kind !== "replay" && entry.status === null);
  if (unknown !== undefined) return unknown;
  const replay = enabled.find((entry) => entry.profile.kind === "replay" && usable(entry));
  if (replay !== undefined) return replay;
  if (usable(byPreference)) return byPreference;
  return (
    enabled.find((entry) => entry.profile.kind !== "replay") ??
    enabled.find((entry) => entry.profile.kind === "replay") ??
    providers[0]
  );
}

/** The mode a new thread starts in: the project's, else the owner's, else ask, among the tool's. */
export function choosePermissionMode(
  supported: readonly PermissionMode[] | undefined,
  project: Project | null,
  preferred: PermissionMode,
): PermissionMode {
  if (supported === undefined || supported.length === 0) return preferred;
  const candidates: PermissionMode[] = [
    ...(project === null ? [] : [project.defaultMode]),
    preferred,
    "ask",
  ];
  return candidates.find((candidate) => supported.includes(candidate)) ?? supported[0] ?? preferred;
}

/** The model a fresh thread uses on a profile: the project's default, else the first offered. */
export function firstModelFor(
  entry: ProviderEntry | undefined,
  project: Project | null,
): ModelSelection | null {
  if (entry === undefined) return null;
  const preset = project?.defaultModel;
  if (preset !== null && preset !== undefined && preset.profileId === entry.profile.id) {
    return {
      model: preset.model,
      ...(preset.effort === undefined ? {} : { effort: preset.effort }),
    };
  }
  const model = entry.status?.models[0];
  if (model === undefined) return null;
  return {
    model: model.id,
    ...(model.defaultEffort === undefined ? {} : { effort: model.defaultEffort }),
  };
}
