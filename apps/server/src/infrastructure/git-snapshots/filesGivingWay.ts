import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { ConflictError } from "@chorus/core";

const REPOSITORY_MARKER = ".git";

type Standing = "file" | "folder" | "nothing";

/**
 * The files on disk that give way when `paths` are written: one at the path itself, one that stands
 * where a folder is due, and all that a folder holds where a file is due. A link is not followed and
 * not listed, as it has no content of its own. Throws when such a folder holds a repository.
 */
export async function filesGivingWay(root: string, paths: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  const seen = new Map<string, Standing>();
  for (const path of paths) {
    let at = "";
    let standing: Standing = "folder";
    for (const name of path.split("/")) {
      at = at === "" ? name : `${at}/${name}`;
      standing = seen.get(at) ?? (await whatStandsAt(join(root, at)));
      seen.set(at, standing);
      if (standing !== "folder") break;
    }
    if (standing === "file") found.add(at);
    if (standing === "folder") for (const file of await filesIn(root, at)) found.add(file);
  }
  return [...found];
}

async function whatStandsAt(path: string): Promise<Standing> {
  try {
    const info = await lstat(path);
    if (info.isFile()) return "file";
    return info.isDirectory() ? "folder" : "nothing";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "nothing";
    throw error;
  }
}

async function filesIn(root: string, folder: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(join(root, folder), { withFileTypes: true });
  if (entries.some(({ name }) => name === REPOSITORY_MARKER)) {
    throw new ConflictError(
      `The git repository in ${folder} would be deleted with its history, which no copy can hold. Move it elsewhere first.`,
    );
  }
  for (const entry of entries) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await filesIn(root, path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}
