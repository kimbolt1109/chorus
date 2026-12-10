import type { ModelInfo } from "../provider/models.js";
import type { QuotaWindow } from "../provider/profiles.js";
import type { ProviderEntry } from "../sync/streams.js";

/**
 * Which models a tool's quota readings rule out. Used by the Chief's team suggestion so a model
 * whose limit is used up is not given a seat it cannot fill until the limit resets.
 */

export interface QuotaCandidate {
  readonly entry: ProviderEntry;
  readonly info: ModelInfo;
}

export interface WithoutSpent<T> {
  readonly kept: T[];
  /** True when at least one model was dropped for being at its limit. */
  readonly droppedAny: boolean;
}

/**
 * A window spends a model when it belongs to no pool, when it belongs to the model's pool, or
 * when the model has no pool and the window is scoped to a model family the model's name carries
 * (Claude's "Weekly Opus" window and its Opus models).
 */
function spends(window: QuotaWindow, info: ModelInfo): boolean {
  if (window.pool === null) return true;
  if (info.quotaPool !== null) return window.pool === info.quotaPool;
  return `${info.id} ${info.label}`.toLowerCase().includes(window.pool.toLowerCase());
}

/** The fullest window at the cutoff that spends this model, or null when it has room. */
function spentWindow(candidate: QuotaCandidate, cutoffPercent: number): QuotaWindow | null {
  let worst: QuotaWindow | null = null;
  for (const window of candidate.entry.quota?.windows ?? []) {
    if (window.usedPercent < cutoffPercent) continue;
    if (!spends(window, candidate.info)) continue;
    if (worst === null || window.usedPercent > worst.usedPercent) worst = window;
  }
  return worst;
}

/**
 * Drops the models whose quota is at the cutoff, one note per provider that lost any. When that
 * would leave nothing, it keeps them all: a team that waits for a reset beats no team.
 */
export function withoutSpent<T extends QuotaCandidate>(
  candidates: readonly T[],
  cutoffPercent: number,
  notes: string[],
): WithoutSpent<T> {
  const worstByProvider = new Map<string, { label: string; window: QuotaWindow }>();
  const kept: T[] = [];
  const keptProviders = new Set<string>();
  for (const candidate of candidates) {
    const id = candidate.entry.profile.id;
    const window = spentWindow(candidate, cutoffPercent);
    if (window === null) {
      kept.push(candidate);
      keptProviders.add(id);
      continue;
    }
    const known = worstByProvider.get(id);
    if (known === undefined || window.usedPercent > known.window.usedPercent) {
      worstByProvider.set(id, { label: candidate.entry.profile.label, window });
    }
  }
  if (kept.length === 0) {
    if (candidates.length > 0) {
      notes.push("Every connected tool is at its usage limit, so the team will wait for a reset.");
    }
    return { kept: [...candidates], droppedAny: false };
  }
  for (const [id, { label, window }] of worstByProvider) {
    const what = keptProviders.has(id) ? "some of its models are" : "it is";
    const named = /\b(limit|window)$/i.test(window.label) ? window.label : `${window.label} window`;
    notes.push(
      `${label} is at ${Math.round(window.usedPercent)}% of its ${named}, so ${what} left out.`,
    );
  }
  return { kept, droppedAny: worstByProvider.size > 0 };
}
