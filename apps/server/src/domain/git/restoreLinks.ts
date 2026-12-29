import { nameFiles } from "@chorus/core";

import type { RestoreResult } from "./workspaceGit.js";

/** How many of the files left alone are named. */
const NAMED = 5;

/**
 * What the owner has to know after files were put back in a folder with links to other folders, in
 * whole sentences; empty when there is nothing to say. Every link that was taken away is named: where
 * it led is kept nowhere else.
 */
export function tellOfLinks({ left, unlinked }: RestoreResult): string[] {
  const told: string[] = [];
  if (unlinked.length > 0) {
    const links = unlinked.map(({ path, target }) => `${path} (to ${target})`);
    told.push(
      `Links made since then were taken away, but nothing was changed where they led: ${links.join(", ")}.`,
    );
  }
  if (left.length > 0) {
    const files = nameFiles({ paths: left, total: left.length }, NAMED);
    told.push(`Left as they are now, because a link leads to another folder there: ${files}.`);
  }
  return told;
}

/** Those of `paths` that a restore did not leave as they were, by themselves or with a link above. */
export function pathsPutBack(paths: readonly string[], { left }: RestoreResult): string[] {
  const names = new Set(left);
  const isLeft = (path: string): boolean => {
    for (let end = path.length; end > 0; end = path.lastIndexOf("/", end - 1)) {
      if (names.has(path.slice(0, end))) return true;
    }
    return false;
  };
  return paths.filter((path) => !isLeft(path));
}
