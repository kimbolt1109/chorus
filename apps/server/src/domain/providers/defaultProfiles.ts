import type { ProviderProfile } from "@chorus/core";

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
    enabled: true,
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
 * Includes Claude Code, Codex, Antigravity, OpenCode, Qwen Code, Hermes, and Replay (all enabled).
 */
export function defaultProviderProfiles(): ProviderProfile[] {
  return DEFAULT_PROFILES.map((profile) => ({ ...profile }));
}
