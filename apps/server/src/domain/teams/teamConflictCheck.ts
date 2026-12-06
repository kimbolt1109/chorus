import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

const BINARY_PROBE_BYTES = 8000;
const OPENING_MARKER = /^<{7}(?: |$)/;
const SEPARATOR_MARKER = /^={7}$/;
const CLOSING_MARKER = /^>{7}(?: |$)/;

export interface ConflictFileSnapshot {
  exists: boolean;
  hash: string | null;
  isBinary: boolean;
  hasMarkers: boolean;
}

/**
 * Returns true only when text contains a complete git conflict marker sequence
 * (`<<<<<<<` followed by `=======` followed by `>>>>>>>` at line starts).
 * A standalone Markdown Setext heading (`=======`) returns false.
 */
export function hasTextConflictMarkers(text: string): boolean {
  let state: "none" | "ours" | "theirs" = "none";
  for (const line of text.split(/\r?\n/)) {
    if (state === "none") {
      if (OPENING_MARKER.test(line)) state = "ours";
    } else if (state === "ours") {
      if (SEPARATOR_MARKER.test(line)) state = "theirs";
    } else if (CLOSING_MARKER.test(line)) {
      return true;
    }
  }
  return false;
}

/** Captures the pre-resolver state of every conflicted path directly from disk. */
export async function snapshotConflictedFiles(
  worktreePath: string,
  conflicts: readonly string[],
): Promise<Map<string, ConflictFileSnapshot>> {
  const snapshots = new Map<string, ConflictFileSnapshot>();
  await Promise.all(
    conflicts.map(async (relPath) => {
      snapshots.set(relPath, await inspectWorktreeFile(worktreePath, relPath));
    }),
  );
  return snapshots;
}

/**
 * Inspects conflicted paths directly on disk (never trusting truncated diff patches) alongside
 * `git status` unmerged paths to detect unresolved text, binary, and delete/modify conflicts.
 */
export async function findUnresolvedConflicts(
  worktreePath: string,
  git: WorkspaceGit,
  conflicts: readonly string[],
  beforeSnapshots: ReadonlyMap<string, ConflictFileSnapshot>,
): Promise<string[]> {
  const status = await git.status(worktreePath);
  const stillUnmerged = new Set(
    status.files.filter((file) => file.status === "conflicted").map((file) => file.path),
  );
  const paths = new Set([...conflicts, ...stillUnmerged]);
  const unresolved: string[] = [];

  for (const relPath of paths) {
    const after = await inspectWorktreeFile(worktreePath, relPath);
    const before = beforeSnapshots.get(relPath);
    const unmerged = stillUnmerged.has(relPath);

    if (after.exists && !after.isBinary && after.hasMarkers) {
      unresolved.push(relPath);
      continue;
    }

    if (!unmerged) continue;

    if (after.exists && after.isBinary) {
      if (before === undefined || !before.exists || before.hash === after.hash) {
        unresolved.push(relPath);
      }
      continue;
    }

    if (!after.exists) {
      if (before === undefined || !before.exists) {
        unresolved.push(relPath);
      }
      continue;
    }

    // Text file with no conflict markers still unmerged in the index (e.g. delete/modify conflict):
    // if git wrote no markers initially and the resolver neither edited nor staged it, it is unresolved.
    if (before !== undefined && before.exists && !before.hasMarkers && before.hash === after.hash) {
      unresolved.push(relPath);
    }
  }

  return unresolved;
}

async function inspectWorktreeFile(
  worktreePath: string,
  relPath: string,
): Promise<ConflictFileSnapshot> {
  const fullPath = safeWorktreePath(worktreePath, relPath);
  if (fullPath === null) {
    return { exists: false, hash: null, isBinary: false, hasMarkers: false };
  }
  let buf: Buffer;
  try {
    buf = await readFile(fullPath);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT" || code === "EISDIR") {
      return { exists: false, hash: null, isBinary: false, hasMarkers: false };
    }
    throw error;
  }
  const hash = createHash("sha256").update(buf).digest("hex");
  const isBinary = buf.subarray(0, Math.min(buf.length, BINARY_PROBE_BYTES)).includes(0);
  const hasMarkers = isBinary ? false : hasTextConflictMarkers(buf.toString("utf8"));
  return { exists: true, hash, isBinary, hasMarkers };
}

function safeWorktreePath(worktreePath: string, relPath: string): string | null {
  const root = resolve(worktreePath);
  const candidate = resolve(root, relPath);
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return candidate;
}
