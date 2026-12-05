import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { ValidationError } from "@chorus/core";

export type ChangeKind = "add" | "modify" | "refused";

/** Absolute path of `path` under `cwd`, or null when it resolves outside the workspace or onto it. */
export function resolveInsideWorkspace(cwd: string, path: string): string | null {
  const root = resolve(cwd);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return target;
}

export async function changeKindFor(cwd: string, path: string): Promise<ChangeKind> {
  const target = resolveInsideWorkspace(cwd, path);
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
  const target = resolveInsideWorkspace(cwd, path);
  if (target === null) {
    throw new ValidationError("file_change path resolves outside the session workspace");
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}
