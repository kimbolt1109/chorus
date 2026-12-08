import type { ShellSnapshot } from "@chorus/core";

export interface SetupProgress {
  projectCount: number;
  /** Agents that are installed and not known to be signed out. */
  readyAgents: string[];
  /** Agents that are installed but report being signed out. */
  signedOutAgents: string[];
}

/**
 * How far first-run setup has come. The replay provider is a built-in test double, so it never
 * counts as a connected agent: only a real CLI can do work in a project.
 */
export function setupProgress(shell: ShellSnapshot | null): SetupProgress {
  const agents = (shell?.providers ?? []).filter(
    ({ profile, status }) => profile.enabled && profile.kind !== "replay" && status?.installed,
  );
  return {
    projectCount: shell?.projects.length ?? 0,
    readyAgents: agents
      .filter(({ status }) => status?.signedIn !== "no")
      .map(({ profile }) => profile.label),
    signedOutAgents: agents
      .filter(({ status }) => status?.signedIn === "no")
      .map(({ profile }) => profile.label),
  };
}
