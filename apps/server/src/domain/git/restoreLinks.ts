import { nameFiles } from "@chorus/core";

import type { RestoreResult } from "./workspaceGit.js";

const NAMED = 5;

/**
 * What the owner has to know after files were put back in a folder with links to other folders, in
 * whole sentences; empty when there is nothing to say.
 */
export function tellOfLinks({ left, unlinked }: RestoreResult): string[] {
  const told: string[] = [];
  if (unlinked.length > 0) {
    const links = unlinked.map(({ path, target }) => `${path} (to ${target})`);
    told.push(
      `Links made since then were taken away, but nothing was changed where they led: ${named(links)}.`,
    );
  }
  if (left.length > 0) {
    told.push(
      `Left as they are now, because they lie behind a link to another folder: ${named(left)}.`,
    );
  }
  return told;
}

function named(paths: readonly string[]): string {
  return nameFiles({ paths, total: paths.length }, NAMED);
}
