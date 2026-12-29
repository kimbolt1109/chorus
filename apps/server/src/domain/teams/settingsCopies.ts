import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

interface SettingsCopy {
  content: Buffer;
  mode: number;
}

/** Settings files as they are now, by path in their folder. A link is not among them. */
export type SettingsCopies = ReadonlyMap<string, SettingsCopy>;

/**
 * Reads `files` of the folder `cwd` into memory. They are what git ignores, and may hold secrets, so
 * no commit and nothing else on the disk is to hold them. One that cannot be read is left out.
 */
export async function copySettings(cwd: string, files: readonly string[]): Promise<SettingsCopies> {
  const copies = new Map<string, SettingsCopy>();
  for (const file of files) {
    const path = join(cwd, file);
    try {
      const { mode, isLink } = await kindOf(path);
      if (!isLink) copies.set(file, { content: await readFile(path), mode });
    } catch {
      continue;
    }
  }
  return copies;
}

/** Writes back the files that are not as they were copied. Nothing is written behind a link. */
export async function putSettingsBack(cwd: string, copies: SettingsCopies): Promise<void> {
  for (const [file, { content, mode }] of copies) {
    const path = join(cwd, file);
    if (await isStill(path, content)) continue;
    if (await isBehindLink(cwd, file)) throw new Error(`${file} lies behind a link now`);
    await rm(path, { recursive: true, force: true });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { mode });
  }
}

async function kindOf(path: string): Promise<{ mode: number; isLink: boolean }> {
  const entry = await lstat(path);
  return { mode: entry.mode, isLink: entry.isSymbolicLink() };
}

async function isStill(path: string, content: Buffer): Promise<boolean> {
  try {
    return !(await kindOf(path)).isLink && content.equals(await readFile(path));
  } catch {
    return false;
  }
}

/** Whether a folder that `file` lies in is a link to somewhere else. */
async function isBehindLink(cwd: string, file: string): Promise<boolean> {
  for (let above = dirname(file); above !== "."; above = dirname(above)) {
    const isLink = await kindOf(join(cwd, above)).then(
      (kind) => kind.isLink,
      () => false,
    );
    if (isLink) return true;
  }
  return false;
}
