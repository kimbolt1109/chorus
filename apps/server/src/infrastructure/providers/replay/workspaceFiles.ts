import type { Stats } from "node:fs";
import { lstat, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { ValidationError } from "@chorus/core";

export type ChangeKind = "add" | "modify" | "refused";

/** Absolute path of `path` under `cwd`, or null when it resolves outside the workspace or onto it. Lexical only. */
export function resolveInsideWorkspace(cwd: string, path: string): string | null {
  const root = resolve(cwd);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return target;
}

/**
 * `resolveInsideWorkspace` plus the real location on disk. Node follows symlinks and Windows
 * junctions, so a link inside the workspace that points elsewhere would redirect the write. The
 * target must not be a link itself, and its nearest existing ancestor must resolve under the real
 * workspace root. Anything that cannot be checked is refused.
 */
export async function resolveWorkspaceTarget(cwd: string, path: string): Promise<string | null> {
  const target = resolveInsideWorkspace(cwd, path);
  if (target === null) return null;
  try {
    const root = await realpath(resolve(cwd));
    return (await resolvesInside(root, target)) ? target : null;
  } catch {
    return null;
  }
}

async function resolvesInside(root: string, target: string): Promise<boolean> {
  let probe = target;
  for (;;) {
    const info = await lstatIfPresent(probe);
    if (info !== null) {
      if (probe === target && info.isSymbolicLink()) return false;
      return isWithin(root, await realpath(probe));
    }
    const parent = dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
}

async function lstatIfPresent(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function isWithin(root: string, real: string): boolean {
  const rel = relative(root, real);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export async function changeKindFor(cwd: string, path: string): Promise<ChangeKind> {
  const target = await resolveWorkspaceTarget(cwd, path);
  if (target === null) return "refused";
  try {
    await stat(target);
    return "modify";
  } catch {
    return "add";
  }
}

export async function writeWorkspaceFile(
  cwd: string,
  path: string,
  content: string,
): Promise<void> {
  const target = await resolveWorkspaceTarget(cwd, path);
  if (target === null) {
    throw new ValidationError("file_change path resolves outside the session workspace");
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}
