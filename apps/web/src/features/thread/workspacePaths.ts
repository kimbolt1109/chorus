import type { Thread } from "@chorus/core";

/** The absolute directory a thread's agent works in: its worktree, scratch folder or project. */
export function threadWorkspaceRoot(
  thread: Pick<Thread, "worktree" | "scratch" | "scratchDir">,
  projectPath: string | null,
): string | null {
  if (thread.worktree !== null) return thread.worktree.path;
  if (thread.scratch && thread.scratchDir !== null) return thread.scratchDir;
  return projectPath;
}

/**
 * A path as it reads inside the workspace: null for the root itself, a relative path for a folder
 * inside it, and the absolute path for anything outside. Windows paths compare case-insensitively.
 */
export function relativeToRoot(path: string, root: string | null): string | null {
  if (root === null) return path;
  const target = trimTrailingSlashes(path.replace(/\\/g, "/"));
  const base = trimTrailingSlashes(root.replace(/\\/g, "/"));
  const windows = /^[A-Za-z]:\//.test(base) || root.includes("\\");
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(target, base)) return null;
  const prefix = `${base}/`;
  if (target.length <= prefix.length || !same(target.slice(0, prefix.length), prefix)) return path;
  const rest = target.slice(prefix.length);
  return path.includes("\\") ? rest.replace(/\//g, "\\") : rest;
}

function trimTrailingSlashes(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}
