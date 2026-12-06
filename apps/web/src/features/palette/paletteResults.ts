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
  const source = text.toLowerCase();
  const start = source.indexOf(term);
  if (start >= 0) return Array.from({ length: term.length }, (_, index) => index + start);
  const positions: number[] = [];
  let cursor = 0;
  for (const character of term) {
    const found = source.indexOf(character, cursor);
    if (found < 0) return [];
    positions.push(found);
    cursor = found + character.length;
  }
  return positions;
}

export function filterResults(results: PaletteResult[], terms: string[]): PaletteResult[] {
  return results
    .map((result) => {
      let score = 0;
      for (const term of terms) {
        const title = matchingPositions(result.title, term);
        const match = title.length > 0 ? title : matchingPositions(result.meta ?? "", term);
        const first = match[0];
        const last = match.at(-1);
        if (first === undefined || last === undefined) return { result, score: Infinity };
        score += first + (last - first + 1 - match.length) * 2 + (title.length > 0 ? 0 : 20);
      }
      return { result, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => a.score - b.score)
    .map(({ result }) => result);
}
