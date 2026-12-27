import { lstat, readdir, readlink, rm } from "node:fs/promises";
import { join } from "node:path";

import type { RemovedLink } from "@/domain/git/workspaceGit.js";

/**
 * The links in a working tree that stand where a folder does. Git takes an NTFS junction for a plain
 * folder: it lists, writes and deletes what is behind one, and that is somebody else's.
 */
export class FolderLinks {
  private readonly seen = new Map<string, boolean>();

  constructor(private readonly root: string) {}

  /** The outermost link among the folders that lead to `path`; null when there is none. */
  async above(path: string): Promise<string | null> {
    for (let slash = path.indexOf("/"); slash > 0; slash = path.indexOf("/", slash + 1)) {
      const folder = path.slice(0, slash);
      let isFound = this.seen.get(folder);
      if (isFound === undefined) {
        isFound = await isLink(join(this.root, folder));
        this.seen.set(folder, isFound);
      }
      if (isFound) return folder;
    }
    return null;
  }

  /** The link at `path` itself, or all those in the folder that is there. */
  async at(path: string): Promise<string[]> {
    const info = await lstat(join(this.root, path)).catch(() => null);
    if (info?.isSymbolicLink() === true) return [path];
    return info?.isDirectory() === true ? this.within(path) : [];
  }

  private async within(folder: string): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(join(this.root, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isSymbolicLink()) found.push(path);
      else if (entry.isDirectory()) found.push(...(await this.within(path)));
    }
    return found;
  }
}

export async function isLink(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isSymbolicLink() === true;
}

/**
 * Deletes links, never what they lead to, and answers with where that is. Something else that is
 * there by now stays.
 */
export async function removeLinks(root: string, links: Iterable<string>): Promise<RemovedLink[]> {
  const removed: RemovedLink[] = [];
  for (const path of links) {
    const link = join(root, path);
    if (!(await isLink(link))) continue;
    const target = await readlink(link);
    await rm(link, { force: true });
    removed.push({ path, target });
  }
  return removed;
}
