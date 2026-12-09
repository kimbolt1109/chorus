import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { ConflictError, NotFoundError, ValidationError } from "@chorus/core";

import type { WorkspaceFilesPort } from "@/domain/projects/projectPorts.js";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".worktrees"]);
const BINARY_PROBE_BYTES = 8 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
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
  ): Promise<{ text: string; truncated: boolean; binary: boolean; mtimeMs: number }> {
    const resolvedTarget = await resolveSafeFilePath(rootDir, relativePath);
    const info = await stat(resolvedTarget);
    if (!info.isFile()) {
      throw new ValidationError(`Path "${relativePath}" is not a file`);
    }

    const toRead = Math.min(info.size, MAX_TEXT_BYTES + 1);
    const buffer = await readLeadingBytes(resolvedTarget, toRead);
    const probeLen = Math.min(buffer.length, BINARY_PROBE_BYTES);
    const mtimeMs = Math.floor(info.mtimeMs);
    if (buffer.subarray(0, probeLen).includes(0)) {
      return { text: "", truncated: false, binary: true, mtimeMs };
    }

    const truncated = info.size > MAX_TEXT_BYTES || buffer.length > MAX_TEXT_BYTES;
    const textBytes = truncated
      ? trimIncompleteUtf8Tail(buffer.subarray(0, MAX_TEXT_BYTES))
      : buffer;
    return { text: textBytes.toString("utf8"), truncated, binary: false, mtimeMs };
  }

  async writeFile(
    rootDir: string,
    relativePath: string,
    text: string,
    options: { expectedMtimeMs?: number } = {},
  ): Promise<{ mtimeMs: number }> {
    if (text.includes("\0")) {
      throw new ValidationError("File contents must be UTF-8 text without null bytes");
    }
    const size = Buffer.byteLength(text, "utf8");
    if (size > MAX_WRITE_BYTES) {
      throw new ValidationError(
        `File contents are ${size} bytes, over the ${MAX_WRITE_BYTES} byte write limit`,
      );
    }

    const target = await resolveWritablePath(rootDir, relativePath);
    const current = await statFileOrNull(target.path);

    if (options.expectedMtimeMs !== undefined && current !== null) {
      if (Math.floor(current.mtimeMs) !== Math.floor(options.expectedMtimeMs)) {
        throw new ConflictError("File changed on disk since it was opened. Reload before saving.");
      }
    }

    const mode = current !== null ? current.mode & 0o777 : 0o644;
    await writeAtomically(target.directory, target.path, text, mode);

    const info = await stat(target.path);
    return { mtimeMs: Math.floor(info.mtimeMs) };
  }
}

export function createWorkspaceFiles(): WorkspaceFilesPort {
  return new WorkspaceFiles();
}

async function writeAtomically(
  directory: string,
  target: string,
  text: string,
  mode: number,
): Promise<void> {
  const temp = join(directory, `.chorus-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, text, { encoding: "utf8", mode });
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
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

/**
 * The real directory a write lands in and the real file it replaces. The parent and any existing
 * target are resolved through symlinks and must stay inside the root; a dangling symlink is refused
 * because its target cannot be proven to be inside the root.
 */
async function resolveWritablePath(
  rootDir: string,
  relativePath: string,
): Promise<{ directory: string; path: string }> {
  if (relativePath.includes("\0")) {
    throw new ValidationError(`Path "${relativePath}" must not contain null bytes`);
  }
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

  const name = basename(candidate);
  if (name === "" || name === "." || name === "..") {
    throw new ValidationError(`Path "${relativePath}" is not a file`);
  }

  const realDirectory =
    (await safeRealpath(dirname(candidate))) ??
    (await createMissingDirectories(realRoot, resolvedRoot, dirname(candidate), relativePath));
  if (!isWithin(realRoot, realDirectory)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }

  const target = join(realDirectory, name);
  const existing = await safeRealpath(target);
  if (existing !== null) {
    if (!isWithin(realRoot, existing)) {
      throw new ValidationError(`Path "${relativePath}" escapes the project root`);
    }
    const info = await statFileOrNull(existing);
    if (info !== null && !info.isFile()) {
      throw new ValidationError(`Path "${relativePath}" is not a file`);
    }
    return { directory: dirname(existing), path: existing };
  }

  if (await isSymbolicLink(target)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }
  return { directory: realDirectory, path: target };
}

/**
 * Creates the folders a new file needs (an ADR drafted into a project with no `docs/adr` yet).
 * The nearest folder that exists must resolve inside the root, and no missing step may be a
 * dangling link, so a created folder can never land outside the project.
 */
async function createMissingDirectories(
  realRoot: string,
  resolvedRoot: string,
  directory: string,
  relativePath: string,
): Promise<string> {
  let ancestor = directory;
  let realAncestor: string | null = null;
  while (realAncestor === null) {
    if ((await lstatOrNull(ancestor)) !== null) {
      throw new ValidationError(`Path "${relativePath}" escapes the project root`);
    }
    const parent = dirname(ancestor);
    if (parent === ancestor || !isWithin(resolvedRoot, parent)) {
      throw new NotFoundError("Directory", dirname(relativePath));
    }
    ancestor = parent;
    realAncestor = await safeRealpath(ancestor);
  }
  if (!isWithin(realRoot, realAncestor)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }
  await mkdir(join(realAncestor, relative(ancestor, directory)), { recursive: true });
  const created = await safeRealpath(directory);
  if (created === null || !isWithin(realRoot, created)) {
    throw new ValidationError(`Path "${relativePath}" escapes the project root`);
  }
  return created;
}

async function lstatOrNull(target: string): Promise<Stats | null> {
  try {
    return await lstat(target);
  } catch {
    return null;
  }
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

async function statFileOrNull(target: string): Promise<Stats | null> {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

async function isSymbolicLink(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isSymbolicLink();
  } catch {
    return false;
  }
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
