import type { ProviderProfile, ProviderStatus } from "@chorus/core";

const DEFAULT_PROFILES: readonly ProviderProfile[] = [
  {
    id: "claude",
    kind: "claude",
    label: "Claude Code",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "codex",
    kind: "codex",
    label: "Codex",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "agy",
    kind: "acp",
    flavor: "agy",
    label: "Antigravity",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "opencode",
    kind: "acp",
    flavor: "opencode",
    label: "OpenCode",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "qwen",
    kind: "qwen",
    label: "Qwen Code",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "hermes",
    kind: "hermes",
    label: "Hermes",
    binaryPath: null,
    enabled: false,
    lean: false,
    maxConcurrentSessions: 2,
  },
  {
    id: "replay",
    kind: "replay",
    label: "Replay (dev)",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
];

/**
 * Default provider profiles seeded on first boot before the user edits them.
 * Includes Claude Code, Codex, Antigravity, OpenCode, Qwen Code, Hermes, and Replay. All are enabled
 * but Hermes, which runs every command without asking: that is the owner's choice to make.
 */
export function defaultProviderProfiles(): ProviderProfile[] {
  return DEFAULT_PROFILES.map((profile) => ({ ...profile }));
}

/**
 * Switches off a Hermes that was on by default and has never been found on this PC, so that it does
 * not become available, with full access, only because it can be found now.
 */
export function withoutUnfoundHermes(
  profiles: readonly ProviderProfile[],
  statuses: Readonly<Record<string, ProviderStatus>>,
): ProviderProfile[] {
  return profiles.map((profile) =>
    profile.kind === "hermes" &&
    profile.enabled &&
    profile.binaryPath === null &&
    statuses[profile.id]?.installed !== true
      ? { ...profile, enabled: false }
      : profile,
  );
}
