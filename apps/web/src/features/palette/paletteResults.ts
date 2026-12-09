import {
  rankRecentModels,
  type ModelSelection,
  type ModelUse,
  type RecentModel,
  type ShellSnapshot,
} from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { badgeForProfile } from "@/ui/display/ProviderBadge";
import type { IconName } from "@/ui/icons/Icon";

export interface PaletteAction {
  id: string;
  title: string;
  icon: IconName;
  shortcut?: string;
  run(): void;
}

export type PaletteGroup = "Threads" | "Actions" | "Models";

export interface PaletteResult extends PaletteAction {
  group: PaletteGroup;
  meta?: string;
  provider?: ReturnType<typeof badgeForProfile>;
}

interface MatchedResult extends PaletteResult {
  titleMatches: number[];
  metaMatches: number[];
}

export type ModelSwitchHandler = (profileId: string, model: ModelSelection) => void;

/** The palette draws this many model rows; typing still searches every model. */
export const MODEL_ROW_LIMIT = 50;

/** The rows to draw (the first `limit`, so the ranking is kept) and how many were left out. */
export function capModelRows<T>(
  rows: readonly T[],
  limit: number = MODEL_ROW_LIMIT,
): { shown: T[]; hidden: number } {
  return { shown: rows.slice(0, limit), hidden: Math.max(0, rows.length - limit) };
}

const connectingWords = new Set([
  "a",
  "an",
  "and",
  "at",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** What the owner starred and used, so the models they reach for come first. */
export interface ModelUsage {
  favorites: readonly ModelUse[];
  recents: readonly RecentModel[];
  nowMs: number;
}

/** Favourites first (in the order starred), then recents by frecency, then the rest as listed. */
function usageRanks(usage: ModelUsage): Map<string, number> {
  const ranks = new Map<string, number>();
  const keyOf = (use: ModelUse) => `${use.profileId}\u0001${use.model}`;
  usage.favorites.forEach((favorite, index) => ranks.set(keyOf(favorite), index));
  rankRecentModels(usage.recents, usage.nowMs).forEach((recent, index) => {
    if (!ranks.has(keyOf(recent))) ranks.set(keyOf(recent), usage.favorites.length + index);
  });
  return ranks;
}

export function buildModelResults(
  shell: ShellSnapshot | null,
  onSelectModel?: ModelSwitchHandler,
  usage?: ModelUsage,
): PaletteResult[] {
  if (!shell || !onSelectModel) return [];
  const results: { result: PaletteResult; key: string }[] = [];
  for (const entry of shell.providers) {
    if (!entry.profile.enabled) continue;
    const provider = badgeForProfile(entry.profile);
    const models = entry.status?.models ?? [];
    for (const info of models) {
      const key = `${entry.profile.id}\u0001${info.id}`;
      if (info.efforts.length > 0) {
        for (const effort of info.efforts) {
          results.push({
            key,
            result: {
              id: `model:${entry.profile.id}:${info.id}:${effort}`,
              group: "Models",
              title: `Switch this thread to ${info.label || info.id}`,
              icon: "sliders",
              meta: `${effort} · ${provider.label}`,
              provider,
              run: () => onSelectModel(entry.profile.id, { model: info.id, effort }),
            },
          });
        }
      } else {
        results.push({
          key,
          result: {
            id: `model:${entry.profile.id}:${info.id}`,
            group: "Models",
            title: `Switch this thread to ${info.label || info.id}`,
            icon: "sliders",
            meta: provider.label,
            provider,
            run: () => onSelectModel(entry.profile.id, { model: info.id }),
          },
        });
      }
    }
  }
  if (usage !== undefined) {
    const ranks = usageRanks(usage);
    const unranked = Number.MAX_SAFE_INTEGER;
    // Array.prototype.sort is stable, so models with the same rank keep their listed order.
    results.sort((a, b) => (ranks.get(a.key) ?? unranked) - (ranks.get(b.key) ?? unranked));
  }
  return results.map(({ result }) => result);
}

export function paletteResults(
  shell: ShellSnapshot | null,
  actions: PaletteAction[],
  onSelectModel?: ModelSwitchHandler,
  usage?: ModelUsage,
): PaletteResult[] {
  const threads: PaletteResult[] = (shell?.threads ?? []).map((thread) => {
    const profile = shell?.providers.find(
      (entry) => entry.profile.id === thread.profileId,
    )?.profile;
    const project = shell?.projects.find(({ id }) => id === thread.projectId);
    const provider = profile ? badgeForProfile(profile) : undefined;
    return {
      id: "thread:" + thread.id,
      group: "Threads",
      title: thread.title || "Untitled thread",
      icon: "thread",
      meta: [project?.name, thread.model.model, provider?.label].filter(Boolean).join(" · "),
      provider,
      run: () => navigate("/t/" + encodeURIComponent(thread.id)),
    };
  });
  const models = buildModelResults(shell, onSelectModel, usage);
  return [
    ...threads,
    ...actions.map((action): PaletteResult => ({ ...action, group: "Actions" })),
    ...models,
  ];
}

export function matchingPositions(text: string, term: string): number[] {
  const literal = term.replace(/[\\.^$*+?()[\]{}|]/g, "\\$&");
  const match = new RegExp(literal, "iu").exec(text);
  if (match) return Array.from({ length: match[0].length }, (_, offset) => match.index + offset);

  const initials = Array.from(text.matchAll(/[\p{L}\p{N}]+/gu))
    .filter(([word]) => !connectingWords.has(word.toLowerCase()))
    .map((word) => ({ letter: Array.from(word[0])[0] ?? "", index: word.index }));
  const letters = Array.from(term.toLowerCase());
  const start = initials.findIndex((_, index) =>
    letters.every((letter, offset) => initials[index + offset]?.letter.toLowerCase() === letter),
  );
  if (start < 0) return [];
  return initials
    .slice(start, start + letters.length)
    .flatMap(({ letter, index }) =>
      Array.from({ length: letter.length }, (_, offset) => index + offset),
    );
}

export function filterResults(results: PaletteResult[], terms: string[]): MatchedResult[] {
  return results
    .flatMap((result) => {
      const titleMatches: number[] = [];
      const metaMatches: number[] = [];
      let titleHits = 0;
      let offset = 0;
      for (const term of terms) {
        const title = matchingPositions(result.title, term);
        const inTitle = title.length > 0;
        const match = inTitle ? title : matchingPositions(result.meta ?? "", term);
        const first = match[0];
        if (first === undefined) return [];
        if (inTitle) {
          titleHits++;
          titleMatches.push(...match);
        } else {
          metaMatches.push(...match);
        }
        offset += first;
      }
      return [{ result: { ...result, titleMatches, metaMatches }, titleHits, offset }];
    })
    .sort((a, b) => b.titleHits - a.titleHits || a.offset - b.offset)
    .map(({ result }) => result);
}
