import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { NotFoundError, ValidationError } from "@chorus/core";

import type { WorkspaceFilesPort } from "@/domain/projects/projectPorts.js";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".worktrees"]);
const BINARY_PROBE_BYTES = 8 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_WALK_ENTRIES = 50_000;

export interface WorkspaceFileMatch {
  path: string;
  kind: "file" | "dir";
}

interface ScoredMatch extends WorkspaceFileMatch {
  rank: number;
}

/** Filesystem implementation of WorkspaceFilesPort: sandboxed to rootDir, symlink-safe. */
export class WorkspaceFiles implements WorkspaceFilesPort {
  async directoryExists(path: string): Promise<boolean> {
    if (path.trim() === "") return false;
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  async searchFiles(rootDir: string, query: string, limit: number): Promise<WorkspaceFileMatch[]> {
    if (limit <= 0) return [];
    const realRoot = await safeRealpath(resolve(rootDir));
    if (realRoot === null) {
      throw new NotFoundError("Directory", rootDir);
    }

    const normalizedQuery = query.trim().toLowerCase().replace(/\\/g, "/");
    const visitedDirs = new Set<string>([canonicalKey(realRoot)]);
    const matches: ScoredMatch[] = [];
    let visitedCount = 0;

    const walk = async (dir: string, parentRel: string): Promise<void> => {
      if (visitedCount >= MAX_WALK_ENTRIES) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (visitedCount >= MAX_WALK_ENTRIES) return;
        if (SKIP_DIRS.has(entry.name)) continue;

        const fullPath = join(dir, entry.name);
        const relPath = parentRel === "" ? entry.name : `${parentRel}/${entry.name}`;

        if (entry.isSymbolicLink()) {
          const resolved = await resolveSymlinkInside(realRoot, fullPath);
          if (resolved === null) continue;
          visitedCount += 1;
          if (resolved.kind === "dir") {
            const key = canonicalKey(resolved.realPath);
            recordMatch(matches, relPath, "dir", normalizedQuery);
            if (!visitedDirs.has(key)) {
              visitedDirs.add(key);
              await walk(fullPath, relPath);
            }
          } else {
            recordMatch(matches, relPath, "file", normalizedQuery);
          }
        } else if (entry.isDirectory()) {
          visitedCount += 1;
          recordMatch(matches, relPath, "dir", normalizedQuery);
          const realDir = await safeRealpath(fullPath);
          if (realDir !== null && isWithin(realRoot, realDir)) {
            const key = canonicalKey(realDir);
            if (!visitedDirs.has(key)) {
              visitedDirs.add(key);
              await walk(fullPath, relPath);
            }
          }
        } else if (entry.isFile()) {
          visitedCount += 1;
          recordMatch(matches, relPath, "file", normalizedQuery);
        }
      }
    };

    await walk(realRoot, "");
    matches.sort(compareMatches);
    return matches.slice(0, limit).map(({ path, kind }) => ({ path, kind }));
  }

  async readFile(
    rootDir: string,
    relativePath: string,
  ): Promise<{ text: string; truncated: boolean; binary: boolean }> {
    const resolvedTarget = await resolveSafeFilePath(rootDir, relativePath);
    const info = await stat(resolvedTarget);
    if (!info.isFile()) {
      throw new ValidationError(`Path "${relativePath}" is not a file`);
    }

    const toRead = Math.min(info.size, MAX_TEXT_BYTES + 1);
    const buffer = await readLeadingBytes(resolvedTarget, toRead);
    const probeLen = Math.min(buffer.length, BINARY_PROBE_BYTES);
    if (buffer.subarray(0, probeLen).includes(0)) {
      return { text: "", truncated: false, binary: true };
    }

    const truncated = info.size > MAX_TEXT_BYTES || buffer.length > MAX_TEXT_BYTES;
    const textBytes = truncated
      ? trimIncompleteUtf8Tail(buffer.subarray(0, MAX_TEXT_BYTES))
      : buffer;
    return { text: textBytes.toString("utf8"), truncated, binary: false };
  }
}

export function createWorkspaceFiles(): WorkspaceFilesPort {
  return new WorkspaceFiles();
}

async function resolveSafeFilePath(rootDir: string, relativePath: string): Promise<string> {
  if (relativePath.trim() === "") {
    throw new ValidationError("File path must not be empty");
  }
  if (isAbsolute(relativePath) || relativePath.startsWith("/") || relativePath.startsWith("\\")) {
    throw new ValidationError(`Path "${relativePath}" must be relative to the project root`);
  }
  const resolvedRoot = resolve(rootDir);
  const candidate = resolve(resolvedRoot, relativePath);
  const rel = relative(resolvedRoot, candidate);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }

  const realRoot = await safeRealpath(resolvedRoot);
  if (realRoot === null) {
    throw new NotFoundError("Directory", rootDir);
  }

  let realTarget: string;
  try {
    realTarget = await realpath(candidate);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new NotFoundError("File", relativePath);
    }
    throw error;
  }

  if (!isWithin(realRoot, realTarget) || canonicalKey(realRoot) === canonicalKey(realTarget)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }
  return realTarget;
}

async function resolveSymlinkInside(
  realRoot: string,
  linkPath: string,
): Promise<{ realPath: string; kind: "file" | "dir" } | null> {
  const realTarget = await safeRealpath(linkPath);
  if (realTarget === null || !isWithin(realRoot, realTarget)) return null;
  try {
    const info = await stat(realTarget);
    if (info.isDirectory()) return { realPath: realTarget, kind: "dir" };
    if (info.isFile()) return { realPath: realTarget, kind: "file" };
    return null;
  } catch {
    return null;
  }
}

async function readLeadingBytes(filePath: string, maxBytes: number): Promise<Buffer> {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(maxBytes);
    let offset = 0;
    while (offset < maxBytes) {
      const { bytesRead } = await handle.read(buffer, offset, maxBytes - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === maxBytes ? buffer : buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function trimIncompleteUtf8Tail(slice: Buffer): Buffer {
  if (slice.length === 0) return slice;
  let index = slice.length - 1;
  let continuations = 0;
  while (index >= 0 && continuations < 3 && ((slice[index] ?? 0) & 0xc0) === 0x80) {
    index -= 1;
    continuations += 1;
  }
  if (index < 0) return slice;
  const lead = slice[index] ?? 0;
  let expected = 1;
  if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else if ((lead & 0x80) !== 0) return slice.subarray(0, index);

  const available = slice.length - index;
  return available < expected ? slice.subarray(0, index) : slice;
}

function recordMatch(
  matches: ScoredMatch[],
  relPath: string,
  kind: "file" | "dir",
  query: string,
): void {
  if (query === "") {
    matches.push({ path: relPath, kind, rank: 0 });
    return;
  }
  const lower = relPath.toLowerCase();
  if (!lower.includes(query)) return;
  const slash = lower.lastIndexOf("/");
  const base = slash === -1 ? lower : lower.slice(slash + 1);
  let rank = 4;
  if (base === query) rank = 0;
  else if (base.startsWith(query)) rank = 1;
  else if (base.includes(query)) rank = 2;
  else if (lower.startsWith(query)) rank = 3;
  matches.push({ path: relPath, kind, rank });
}

function compareMatches(a: ScoredMatch, b: ScoredMatch): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.path.length !== b.path.length) return a.path.length - b.path.length;
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function canonicalKey(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

async function safeRealpath(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}
