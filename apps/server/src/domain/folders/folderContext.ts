import type { FolderListings } from "./folderListings.js";
import type { PathOps } from "./folderPaths.js";
import type { FolderFs } from "./folderPorts.js";

/** How far one search may go before it answers with what it has and says `partial`. */
export interface SearchLimits {
  /** Folder levels below a search root. */
  maxDepth: number;
  maxMs: number;
  /** Folders opened per search, whether from the disk or the cache. */
  maxReads: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = { maxDepth: 4, maxMs: 1200, maxReads: 8000 };

/** What browsing and searching share: the disk port, path rules, the cache and the project list. */
export interface FolderContext {
  fs: FolderFs;
  ops: PathOps;
  listings: FolderListings;
  limits: SearchLimits;
  /** Epoch milliseconds; injected so tests can move time. */
  now(): number;
  /** Where the owner's existing projects live. */
  projectPaths(): readonly string[];
}

export function projectKeys(context: FolderContext): Set<string> {
  return new Set(context.projectPaths().map((path) => context.ops.key(path)));
}

/** The folders that hold the owner's projects, the busiest first. */
export function projectParents(context: FolderContext): string[] {
  const { ops } = context;
  const counts = new Map<string, { path: string; count: number }>();
  for (const project of context.projectPaths()) {
    const parent = ops.parent(project);
    if (parent === null) continue;
    const key = ops.key(parent);
    const entry = counts.get(key);
    if (entry === undefined) counts.set(key, { path: parent, count: 1 });
    else entry.count += 1;
  }
  return [...counts.values()]
    .sort((left, right) => right.count - left.count || left.path.localeCompare(right.path))
    .map((entry) => entry.path);
}

/** Runs `work` over `items` with at most `limit` at once, keeping the order of the results. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}
