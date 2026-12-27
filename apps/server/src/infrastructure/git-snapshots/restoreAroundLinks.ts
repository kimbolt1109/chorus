import { lstat } from "node:fs/promises";
import { join } from "node:path";

import { FolderLinks } from "./folderLinks.js";
import { ancestorsOf, foldCase } from "./restorePlan.js";

export interface RestoreChanges {
  write: readonly string[];
  /** Those of `write` that git does not see in the working tree. */
  lacking: readonly string[];
  remove: readonly string[];
  /** Links to folders that the checkpoint does not have. */
  links: readonly string[];
}

export interface CheckpointFacts {
  /** Every file the checkpoint has. */
  files: () => Promise<readonly string[]>;
  /** What is newer than this was not there yet when the checkpoint was made. */
  takenAtMs: () => Promise<number>;
}

export interface LinkedRestore {
  write: string[];
  remove: string[];
  /** Links that have to go before anything is written. */
  unlink: string[];
  /** Files that stay as they are, because they lie behind a link that stays, and such links. */
  left: string[];
}

/**
 * What of `changes` can be done without writing or deleting behind a link. A link made since the
 * checkpoint goes itself, as a file made since does. All that the checkpoint has in its place is
 * then written, also the files that looked unchanged through the link.
 */
export async function restoreAroundLinks(
  root: string,
  changes: RestoreChanges,
  checkpoint: CheckpointFacts,
): Promise<LinkedRestore> {
  const links = new FolderLinks(root);
  const removed = new Set(changes.remove);
  const names = new Map(changes.links.map((link) => [foldCase(link), link]));
  const behind = new Map<string, string>();
  for (const path of [...changes.write, ...changes.remove]) {
    const link = await links.above(path);
    // One that git knows as a link is among the files to remove, and gone before anything is written.
    if (link === null || removed.has(link)) continue;
    const name = names.get(foldCase(link)) ?? link;
    names.set(foldCase(link), name);
    behind.set(path, name);
  }

  const newer = names.size === 0 ? [] : await madeAfter(root, names.values(), checkpoint);
  const unlink = new Set(newer);
  // A file is due there, so these were not in the working tree of the checkpoint either.
  for (const path of changes.lacking) {
    if (behind.has(path)) continue;
    for (const link of await links.at(path)) if (!removed.has(link)) unlink.add(link);
  }

  const isFree = (path: string) => !behind.has(path);
  const isLeft = (path: string) => !unlink.has(behind.get(path) ?? path);
  const inPlace = newer.length === 0 ? [] : filesBelow(newer, await checkpoint.files());
  const left = [...behind.keys(), ...changes.links].filter(isLeft);
  return {
    write: [...new Set([...changes.write.filter(isFree), ...inPlace])],
    remove: changes.remove.filter(isFree),
    unlink: [...unlink].sort(),
    left: left.sort(),
  };
}

async function madeAfter(
  root: string,
  links: Iterable<string>,
  { takenAtMs }: CheckpointFacts,
): Promise<string[]> {
  const takenAt = await takenAtMs();
  const newer: string[] = [];
  for (const link of links) {
    if ((await lstat(join(root, link))).birthtimeMs > takenAt) newer.push(link);
  }
  return newer;
}

function filesBelow(folders: readonly string[], files: readonly string[]): string[] {
  const names = new Set(folders.map(foldCase));
  return files.filter((file) => ancestorsOf(file).some((folder) => names.has(foldCase(folder))));
}
