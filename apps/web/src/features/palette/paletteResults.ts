import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import type { IconName } from "@/ui/icons/Icon";
import { badgeForProfile } from "@/ui/display/ProviderBadge";

export interface PaletteAction {
  id: string;
  title: string;
  icon: IconName;
  shortcut?: string;
  run(): void;
}

export interface PaletteResult extends PaletteAction {
  group: "Threads" | "Actions";
  meta?: string;
  provider?: ReturnType<typeof badgeForProfile>;
}

interface MatchedResult extends PaletteResult {
  titleMatches: number[];
  metaMatches: number[];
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

export function paletteResults(
  shell: ShellSnapshot | null,
  actions: PaletteAction[],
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
  return [...threads, ...actions.map((action): PaletteResult => ({ ...action, group: "Actions" }))];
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
