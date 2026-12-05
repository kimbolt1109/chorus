import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { LaunchContext, LaunchSpec } from "@/infrastructure/providers/acp/acpFlavor.js";

export const AGY_APP_DATA_DIR = "antigravity-acp";

/** Variables that would redirect agy's profile or sign-in storage; Chorus never sets them. */
const REMOVED_ENV = new Set(["GEMINI_HOME", "AGY_ACP_FORCE_FILE_STORAGE", "SSH_CONNECTION"]);

/**
 * The private profile directory for one profile and permission level. It is keyed by both so a
 * session always resumes from the directory that created it; agy keeps its conversations there.
 */
export function agyProfileDir(dataDir: string, profileId: string, level: string): string {
  return join(dataDir, "agy", safeSegment(profileId), safeSegment(level));
}

/**
 * Writes the settings that decide whether agy asks before acting (`toolPermission`) into the
 * private profile, keeping any other key agy or the user added. Returns the profile directory.
 */
export function prepareAgyProfile(dataDir: string, profileId: string, level: string): string {
  const profileDir = agyProfileDir(dataDir, profileId, level);
  const settingsDir = join(profileDir, AGY_APP_DATA_DIR);
  mkdirSync(settingsDir, { recursive: true });
  const settingsPath = join(settingsDir, "settings.json");
  const settings = { ...readSettings(settingsPath), toolPermission: level, agentMode: "default" };
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  if (readText(settingsPath) !== text) writeFileSync(settingsPath, text, "utf8");
  return profileDir;
}

export function buildAgyLaunch(context: LaunchContext): LaunchSpec {
  const level = context.mode.level;
  if (level === null) throw new Error("agy needs a permission level to pick its private profile");
  const profileDir = prepareAgyProfile(context.deps.dataDir, context.profile.id, level);
  return {
    command: context.binary,
    args: ["acp", "--gemini-dir", profileDir, "--app-data-dir", AGY_APP_DATA_DIR],
    env: { ...context.deps.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    removeEnv: (key) => REMOVED_ENV.has(key.toUpperCase()),
  };
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+$/, "_");
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readSettings(path: string): Record<string, unknown> {
  const text = readText(path);
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
