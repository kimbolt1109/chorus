import type {
  PermissionMode,
  Preferences,
  ProviderEntry,
  ProviderProfile,
  Preferences as PreferencesShape,
} from "@chorus/core";

/** "in 1h 48m", "in 3d", or "now"; null when the reset time is unknown. */
export function formatReset(iso: string | null, now = Date.now()): string | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `in ${hours}h` : `in ${hours}h ${rest}m`;
  const days = Math.floor(hours / 24);
  return `in ${days}d`;
}

/** Signed-out providers cannot run a turn, so their state is the first thing to fix. */
export function providerHealth(status: ProviderEntry["status"]): {
  tone: "success" | "warning" | "danger" | null;
  label: string;
} {
  if (status === null) return { tone: null, label: "Not checked yet" };
  if (!status.installed) return { tone: "danger", label: "Not installed" };
  if (status.signedIn === "no") return { tone: "danger", label: "Signed out" };
  if (status.warnings.length > 0) return { tone: "warning", label: "Needs attention" };
  return {
    tone: status.signedIn === "yes" ? "success" : "warning",
    label: status.signedIn === "yes" ? "Ready" : "Signed in?",
  };
}

/** "3 of 10 vendors connected" for a CLI that fronts several vendors; null for a one-vendor CLI. */
export function vendorSummary(
  status: ProviderEntry["status"],
): { connected: number; total: number; label: string } | null {
  const groups = status?.groups;
  if (groups === undefined || groups.length === 0) return null;
  const connected = groups.filter((group) => group.connected).length;
  const noun = groups.length === 1 ? "vendor" : "vendors";
  return {
    connected,
    total: groups.length,
    label: `${connected} of ${groups.length} ${noun} connected`,
  };
}

/** Only modes the provider enforces natively are offered. */
export function offeredModes(entry: ProviderEntry): readonly PermissionMode[] {
  return entry.capabilities.permissionModes;
}

/**
 * Shallow patch for `preferences.update`: scalars pass through, `remote` merges into the
 * existing object so a partial edit never wipes the other remote fields.
 */
export function preferencesPatch(
  current: Preferences,
  changes: Partial<Preferences>,
): Partial<Preferences> {
  const patch: Partial<Preferences> = {};
  for (const [key, value] of Object.entries(changes) as [keyof Preferences, unknown][]) {
    if (value === undefined) continue;
    if (key === "remote" && isRecord(value)) {
      patch.remote = { ...current.remote, ...value } as PreferencesShape["remote"];
      continue;
    }
    (patch as Record<string, unknown>)[key] = value;
  }
  return patch;
}

/** Turns a profile delta into the whole profile the save RPC expects. */
export function withProfilePatch(
  profile: ProviderProfile,
  patch: Partial<ProviderProfile>,
): ProviderProfile {
  return { ...profile, ...patch };
}

/** Validates an integer text draft against an inclusive [min, max] range on blur/submit. */
export function validateIntInRange(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || !/^-?\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number between ${min} and ${max}.` };
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < min || value > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value };
}

/** Live quota notices for providers approaching or past the team usage cutoff. */
export function routingQuotaWarnings(
  providers: readonly ProviderEntry[],
  cutoffPercent: number,
): string[] {
  const notices: string[] = [];
  const nearThreshold = Math.max(1, cutoffPercent - 5);
  for (const entry of providers) {
    if (!entry.profile.enabled || entry.quota === null) continue;
    for (const window of entry.quota.windows) {
      if (window.usedPercent >= cutoffPercent) {
        notices.push(
          `${entry.profile.label} is at ${Math.round(window.usedPercent)}% of its ${window.label} window (cutoff ${cutoffPercent}%). The router will skip it until reset.`,
        );
      } else if (window.usedPercent >= nearThreshold) {
        notices.push(
          `${entry.profile.label} is at ${Math.round(window.usedPercent)}% of its ${window.label} window, close to the ${cutoffPercent}% cutoff.`,
        );
      }
    }
  }
  return notices;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
