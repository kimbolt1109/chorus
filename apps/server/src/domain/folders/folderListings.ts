import { foldName } from "./folderMatch.js";
import type { FolderFs, FolderStat } from "./folderPorts.js";
import { TtlLruCache } from "./ttlLruCache.js";

export const LISTING_TTL_MS = 30_000;
const MAX_CACHED_LISTINGS = 20_000;
const MAX_CACHED_STATS = 2_000;

/** Folders the search never opens: build output, caches, system areas and tool stores. */
const IGNORED_FOLDERS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  ".next",
  ".cache",
  "appdata",
  "windows",
  "$recycle.bin",
  "system volume information",
  ".venv",
  "__pycache__",
  ".gradle",
  ".cargo",
  ".npm",
  ".pnpm-store",
  // Python distributions and environments: thousands of folders, none of them a project.
  "anaconda3",
  "miniconda3",
  "miniforge3",
  "site-packages",
  "venv",
]);

/** True for a folder name the search skips (the name is already folded). */
export function isIgnoredFolder(foldedName: string): boolean {
  return IGNORED_FOLDERS.has(foldedName) || foldedName.startsWith("program files");
}

export interface DirListing {
  /** Subfolder names as the disk spells them, without the ignored ones. */
  names: string[];
  /** The same names, folded for matching. */
  folded: string[];
  /** The folder holds a `.git` entry: a folder, or a file in a linked worktree. */
  hasGit: boolean;
}

/**
 * Reads folders through the port and remembers the answers for 30 seconds, so a search that is
 * typed one letter at a time reads the disk once, not once per letter.
 */
export class FolderListings {
  private readonly listings: TtlLruCache<DirListing | null>;
  private readonly stats: TtlLruCache<FolderStat | null>;
  private readonly pendingListings = new Map<string, Promise<DirListing | null>>();

  constructor(
    private readonly fs: FolderFs,
    now: () => number,
  ) {
    this.listings = new TtlLruCache({
      maxEntries: MAX_CACHED_LISTINGS,
      ttlMs: LISTING_TTL_MS,
      now,
    });
    this.stats = new TtlLruCache({ maxEntries: MAX_CACHED_STATS, ttlMs: LISTING_TTL_MS, now });
  }

  /** Subfolders of one folder; null when it cannot be read (denied, gone, not a folder). */
  async dirs(path: string): Promise<DirListing | null> {
    const cached = this.listings.get(path);
    if (cached !== undefined) return cached;
    const pending = this.pendingListings.get(path);
    if (pending !== undefined) return pending;

    const read = this.read(path)
      .then((listing) => {
        this.listings.set(path, listing);
        return listing;
      })
      .finally(() => {
        this.pendingListings.delete(path);
      });
    this.pendingListings.set(path, read);
    return read;
  }

  async stat(path: string): Promise<FolderStat | null> {
    const cached = this.stats.get(path);
    if (cached !== undefined) return cached;
    const stat = await this.fs.stat(path).catch(() => null);
    this.stats.set(path, stat);
    return stat;
  }

  private async read(path: string): Promise<DirListing | null> {
    let entries;
    try {
      entries = await this.fs.readDir(path);
    } catch {
      return null;
    }
    const names: string[] = [];
    const folded: string[] = [];
    let hasGit = false;
    for (const entry of entries) {
      if (entry.name === ".git") hasGit = true;
      if (!entry.isDirectory) continue;
      const lower = foldName(entry.name);
      if (isIgnoredFolder(lower)) continue;
      names.push(entry.name);
      folded.push(lower);
    }
    return { names, folded, hasGit };
  }
}
