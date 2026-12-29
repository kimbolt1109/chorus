import { FolderLinks } from "./folderLinks.js";
import { ancestorsOf, foldCase } from "./restorePlan.js";

export interface RestoreChanges {
  write: readonly string[];
  /** Those of `write` that git does not see in the working tree. */
  lacking: readonly string[];
  remove: readonly string[];
  /** Links to folders that show files the checkpoint does not have. */
  links: readonly string[];
}

export interface CheckpointFacts {
  /** Every file the checkpoint has. */
  files: () => Promise<readonly string[]>;
  /** Those of its folders that were links when it was made; null when it does not say. */
  linkedFolders: () => Promise<readonly string[] | null>;
}

export interface LinkedRestore {
  write: string[];
  remove: string[];
  /** Links that have to go before anything is written. */
  unlink: string[];
  /** What stays as it is because of a link: files behind it, or the link when nothing is due there. */
  left: string[];
}

/**
 * What of `changes` can be done without writing or deleting behind a link. A link goes itself only
 * where the checkpoint has a file, or a folder of its own with files. All it has there is then
 * written, also the files that looked unchanged through the link. Any other link stays: the
 * checkpoint had it too, or has nothing to put in its place.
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

  const found = [...names.values()];
  const due = found.length === 0 ? [] : filesBelow(found, await checkpoint.files());
  const inTheWay = linksOver(await ownFiles(due, checkpoint), found);
  const unlink = new Set(inTheWay);
  // A file is due there, so these were not in the working tree of the checkpoint either.
  for (const path of changes.lacking) {
    if (behind.has(path)) continue;
    for (const link of await links.at(path)) if (!removed.has(link)) unlink.add(link);
  }

  const withFiles = new Set(linksOver(due, found));
  const left = new Set(changes.links.filter((link) => !unlink.has(link)));
  for (const [path, link] of behind) {
    if (!unlink.has(link)) left.add(withFiles.has(link) ? path : link);
  }
  const isFree = (path: string) => !behind.has(path);
  return {
    write: [...new Set([...changes.write.filter(isFree), ...filesBelow(inTheWay, due)])],
    remove: changes.remove.filter(isFree),
    unlink: [...unlink].sort(),
    left: [...left].sort(),
  };
}

/** Those of `files` that did not come through a link; none when the checkpoint does not say. */
async function ownFiles(
  files: readonly string[],
  { linkedFolders }: CheckpointFacts,
): Promise<string[]> {
  const linked = files.length === 0 ? null : await linkedFolders();
  if (linked === null) return [];
  const through = new Set(filesBelow(linked, files));
  return files.filter((file) => !through.has(file));
}

function filesBelow(folders: readonly string[], files: readonly string[]): string[] {
  const names = new Set(folders.map(foldCase));
  return files.filter((file) => ancestorsOf(file).some((folder) => names.has(foldCase(folder))));
}

/** Those of `links` that have one of `files` below them. */
function linksOver(files: readonly string[], links: readonly string[]): string[] {
  const folders = new Set(files.flatMap(ancestorsOf).map(foldCase));
  return links.filter((link) => folders.has(foldCase(link)));
}
