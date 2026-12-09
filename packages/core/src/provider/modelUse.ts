import { z } from "zod";

/** A model on one profile, without an effort: what a favourite and a recent use remember. */
export const ModelUseSchema = z.object({
  profileId: z.string().min(1),
  model: z.string().min(1),
});
export type ModelUse = z.infer<typeof ModelUseSchema>;

export const RecentModelSchema = ModelUseSchema.extend({
  /** ISO-8601 time of the latest use. */
  lastUsedAt: z.string().min(1),
  uses: z.number().int().positive(),
});
export type RecentModel = z.infer<typeof RecentModelSchema>;

export const MAX_FAVORITE_MODELS = 64;
export const MAX_RECENT_MODELS = 32;
const MAX_USES = 999;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export function isSameModel(a: ModelUse, b: ModelUse): boolean {
  return a.profileId === b.profileId && a.model === b.model;
}

export function isFavoriteModel(favorites: readonly ModelUse[], use: ModelUse): boolean {
  return favorites.some((favorite) => isSameModel(favorite, use));
}

/** Stars a model that is not starred and unstars one that is; a full list drops its oldest star. */
export function toggleFavoriteModel(favorites: readonly ModelUse[], use: ModelUse): ModelUse[] {
  if (isFavoriteModel(favorites, use)) {
    return favorites.filter((favorite) => !isSameModel(favorite, use));
  }
  return [...favorites, { profileId: use.profileId, model: use.model }].slice(-MAX_FAVORITE_MODELS);
}

/**
 * zoxide's frecency: how often a model was used, scaled by how recently (x4 within the hour,
 * x2 within the day, x0.5 within the week, x0.25 after). An unreadable time counts as old.
 */
export function frecencyScore(
  recent: Pick<RecentModel, "uses" | "lastUsedAt">,
  nowMs: number,
): number {
  const age = nowMs - Date.parse(recent.lastUsedAt);
  if (!Number.isFinite(age)) return recent.uses * 0.25;
  const weight = age < HOUR_MS ? 4 : age < DAY_MS ? 2 : age < WEEK_MS ? 0.5 : 0.25;
  return recent.uses * weight;
}

function timeOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** Recents best first by frecency; the later use wins a tie. */
export function rankRecentModels(recents: readonly RecentModel[], nowMs: number): RecentModel[] {
  return [...recents].sort(
    (a, b) =>
      frecencyScore(b, nowMs) - frecencyScore(a, nowMs) ||
      timeOf(b.lastUsedAt) - timeOf(a.lastUsedAt),
  );
}

/** Records one use: bumps its count and time, then keeps the best `MAX_RECENT_MODELS` by frecency. */
export function recordModelUse(
  recents: readonly RecentModel[],
  use: ModelUse,
  now: string,
): RecentModel[] {
  const existing = recents.find((recent) => isSameModel(recent, use));
  const updated: RecentModel = {
    profileId: use.profileId,
    model: use.model,
    lastUsedAt: now,
    uses: Math.min(MAX_USES, (existing?.uses ?? 0) + 1),
  };
  const others = recents.filter((recent) => !isSameModel(recent, use));
  return rankRecentModels([updated, ...others], Date.parse(now)).slice(0, MAX_RECENT_MODELS);
}
