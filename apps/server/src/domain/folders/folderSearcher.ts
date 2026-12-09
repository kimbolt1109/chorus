import type { FolderHit, FolderSearchParams, FolderSearchResult } from "@chorus/core";

import { mapConcurrent, projectKeys, projectParents, type FolderContext } from "./folderContext.js";
import { foldName, matchFolder, prepareQuery, rankScore } from "./folderMatch.js";

const DEFAULT_SEARCH_LIMIT = 20;
const READ_CONCURRENCY = 16;
const STAT_CONCURRENCY = 24;
const MIN_FINALISTS = 40;
/**
 * Folders where people keep code, found at the top of the home folder and of every drive: these
 * names, or any name with "project" in it ("Side projects"). Folded names only.
 */
function isCodeFolderName(folded: string): boolean {
  return CODE_FOLDER_NAMES.has(folded) || folded.includes("project");
}

const CODE_FOLDER_NAMES: ReadonlySet<string> = new Set([
  "projects",
  "project",
  "dev",
  "code",
  "src",
  "repos",
  "work",
  "source",
  "github",
  "git",
  "workspace",
  "workspaces",
]);

/** A folder name with the names above it, kept as a chain so a node costs one small object. */
interface Chain {
  folded: string;
  parent: Chain | null;
}

interface Candidate {
  path: string;
  name: string;
  depth: number;
  match: number;
  besideProjects: boolean;
  hasGit: boolean;
}

interface ScanNode {
  path: string;
  key: string;
  chain: Chain;
  depth: number;
  maxDepth: number;
  isRoot: boolean;
  /** Folders directly inside are next to the owner's projects. */
  holdsProjects: boolean;
  candidate: Candidate | null;
}

interface SearchRoot {
  path: string;
  maxDepth: number;
  /** Whether the root itself can be a hit. */
  offerSelf: boolean;
  holdsProjects: boolean;
}

/** The search for folders by name: a bounded breadth-first walk, ranked, then verified on disk. */
export async function searchFolders(
  context: FolderContext,
  params: FolderSearchParams,
  signal: AbortSignal,
): Promise<FolderSearchResult> {
  const started = context.now();
  const finish = (hits: FolderHit[], partial: boolean): FolderSearchResult => ({
    hits,
    partial,
    tookMs: Math.max(0, context.now() - started),
  });

  const tokens = prepareQuery(params.query);
  if (tokens.length === 0) return finish([], false);
  const limit = params.limit ?? DEFAULT_SEARCH_LIMIT;
  const dotQuery = params.query.trim().startsWith(".");

  const roots = await findRoots(context);
  const walk = await walkRoots(context, roots, {
    tokens,
    dotQuery,
    signal,
    deadline: started + context.limits.maxMs,
  });
  if (signal.aborted) return finish([], true);

  const hits = await verifyAndRank(context, walk.candidates, limit, signal);
  if (signal.aborted) return finish([], true);
  return finish(hits, walk.partial);
}

async function findRoots(context: FolderContext): Promise<SearchRoot[]> {
  const { fs, ops, listings } = context;
  const home = fs.homeDir();
  const [known, drives] = await Promise.all([fs.knownFolders(), fs.drives()]);
  const roots: SearchRoot[] = [];
  const maxDepth = context.limits.maxDepth;

  for (const path of projectParents(context)) {
    roots.push({ path, maxDepth, offerSelf: true, holdsProjects: true });
  }

  // Code folders sit one level under the home folder or a drive: Projects, dev, code, repos.
  const tops = [home, ...drives];
  const listed = await Promise.all(tops.map((top) => listings.dirs(top)));
  tops.forEach((top, index) => {
    const listing = listed[index];
    if (listing === null || listing === undefined) return;
    listing.names.forEach((name, position) => {
      if (!isCodeFolderName(listing.folded[position] ?? "")) return;
      roots.push({ path: ops.join(top, name), maxDepth, offerSelf: true, holdsProjects: false });
    });
  });

  for (const path of [known.desktop, known.documents, ...known.oneDrive]) {
    if (path === null) continue;
    roots.push({ path, maxDepth, offerSelf: true, holdsProjects: false });
  }
  roots.push({ path: home, maxDepth, offerSelf: false, holdsProjects: false });
  // Other drives get one level: their top folders are candidates, nothing deeper.
  if (fs.flavor === "win32") {
    for (const path of drives) {
      roots.push({ path, maxDepth: 1, offerSelf: false, holdsProjects: false });
    }
  }
  return roots;
}

interface WalkOptions {
  tokens: readonly string[];
  dotQuery: boolean;
  signal: AbortSignal;
  deadline: number;
}

async function walkRoots(
  context: FolderContext,
  roots: readonly SearchRoot[],
  options: WalkOptions,
): Promise<{ candidates: Candidate[]; partial: boolean }> {
  const { ops, listings } = context;
  const { tokens, dotQuery, signal, deadline } = options;
  const candidates: Candidate[] = [];
  const visited = new Set<string>();
  const state = { reads: 0, partial: false, stop: false };
  const isWindows = ops.flavor === "win32";

  let level: ScanNode[] = [];
  for (const root of roots) {
    const key = ops.key(root.path);
    if (visited.has(key)) continue;
    visited.add(key);
    const chain = chainOf(context, root.path);
    const candidate = root.offerSelf ? offer(context, tokens, root.path, chain, 0) : null;
    if (candidate !== null) candidates.push(candidate);
    level.push({
      path: root.path,
      key,
      chain,
      depth: 0,
      maxDepth: root.maxDepth,
      isRoot: true,
      holdsProjects: root.holdsProjects,
      candidate,
    });
  }

  let hangGuard: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<"time">((resolve) => {
    hangGuard = setTimeout(() => resolve("time"), Math.max(0, deadline - context.now()));
  });

  try {
    while (level.length > 0 && !state.stop) {
      const next: ScanNode[] = [];
      const scan = mapConcurrent(level, READ_CONCURRENCY, async (node) => {
        if (state.stop) return;
        if (signal.aborted) {
          state.stop = true;
          return;
        }
        if (state.reads >= context.limits.maxReads || context.now() >= deadline) {
          state.partial = true;
          state.stop = true;
          return;
        }
        state.reads += 1;
        const listing = await listings.dirs(node.path);
        if (state.stop || listing === null) return;
        if (listing.hasGit) {
          if (node.candidate !== null) node.candidate.hasGit = true;
          // A repository is a place to open, not a place to look inside.
          if (!node.isRoot) return;
        }
        const childDepth = node.depth + 1;
        for (let index = 0; index < listing.names.length; index += 1) {
          const name = listing.names[index] ?? "";
          const folded = listing.folded[index] ?? "";
          if (name.startsWith(".") && !dotQuery) continue;
          const key = `${node.key}/${isWindows ? folded : name}`;
          if (visited.has(key)) continue;
          visited.add(key);

          const path = childPath(ops.sep, node.path, name);
          const match = matchFolder(tokens, folded, () => foldedNames(node.chain));
          let candidate: Candidate | null = null;
          if (match > 0) {
            candidate = {
              path,
              name,
              depth: childDepth,
              match,
              besideProjects: node.holdsProjects && childDepth === 1,
              hasGit: false,
            };
            candidates.push(candidate);
          }
          if (childDepth < node.maxDepth) {
            next.push({
              path,
              key,
              chain: { folded, parent: node.chain },
              depth: childDepth,
              maxDepth: node.maxDepth,
              isRoot: false,
              holdsProjects: false,
              candidate,
            });
          }
        }
      });
      const outcome = await Promise.race([scan, timeUp]);
      if (outcome === "time") {
        state.partial = true;
        state.stop = true;
      }
      level = next;
    }
  } finally {
    clearTimeout(hangGuard);
  }
  // Nodes still queued when the walk stopped early were never read.
  if (state.stop && level.length > 0) state.partial = true;
  return { candidates: candidates.slice(), partial: state.partial };
}

/** Checks the best candidates on disk (does the folder exist, is it a repository, how recent) and ranks them. */
async function verifyAndRank(
  context: FolderContext,
  candidates: readonly Candidate[],
  limit: number,
  signal: AbortSignal,
): Promise<FolderHit[]> {
  const { ops, listings } = context;
  const now = context.now();
  const projects = projectKeys(context);

  const roughly = candidates
    .map((candidate) => ({
      candidate,
      score: rankScore(
        candidate.match,
        {
          isGitRepo: candidate.hasGit,
          mtimeMs: null,
          depth: candidate.depth,
          besideProjects: candidate.besideProjects,
        },
        now,
      ),
    }))
    .sort((left, right) => right.score - left.score || compareText(left.candidate, right.candidate))
    .slice(0, Math.max(MIN_FINALISTS, limit * 4));

  const checked = await mapConcurrent(roughly, STAT_CONCURRENCY, async ({ candidate }) => {
    if (signal.aborted) return null;
    const [stat, git] = await Promise.all([
      listings.stat(candidate.path),
      listings.stat(ops.join(candidate.path, ".git")),
    ]);
    if (stat === null || !stat.isDirectory) return null;
    const mtimeMs = Math.max(stat.mtimeMs, git?.mtimeMs ?? 0);
    const isGitRepo = git !== null;
    const score = rankScore(
      candidate.match,
      { isGitRepo, mtimeMs, depth: candidate.depth, besideProjects: candidate.besideProjects },
      now,
    );
    return { candidate, isGitRepo, score };
  });

  return checked
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((left, right) => right.score - left.score || compareText(left.candidate, right.candidate))
    .slice(0, limit)
    .map(({ candidate, isGitRepo, score }) => ({
      name: candidate.name,
      path: candidate.path,
      isGitRepo,
      isProject: projects.has(ops.key(candidate.path)),
      parent: ops.parent(candidate.path) ?? candidate.path,
      score,
    }));
}

/** Equal scores: the shorter path first, then alphabetical, so results do not shuffle. */
function compareText(left: Candidate, right: Candidate): number {
  return left.path.length - right.path.length || (left.path < right.path ? -1 : 1);
}

function childPath(sep: string, parent: string, name: string): string {
  return parent.endsWith(sep) ? parent + name : parent + sep + name;
}

/** The names from the top of the path down to this folder, folded. */
function foldedNames(chain: Chain): string[] {
  const names: string[] = [];
  for (let link: Chain | null = chain; link !== null; link = link.parent) names.push(link.folded);
  return names.reverse();
}

function chainOf(context: FolderContext, path: string): Chain {
  const { ops } = context;
  const names: string[] = [];
  let current: string | null = path;
  while (current !== null) {
    names.push(foldName(ops.base(current)));
    current = ops.parent(current);
  }
  let chain: Chain | null = null;
  for (const folded of names.reverse()) chain = { folded, parent: chain };
  return chain ?? { folded: "", parent: null };
}

function offer(
  context: FolderContext,
  tokens: readonly string[],
  path: string,
  chain: Chain,
  depth: number,
): Candidate | null {
  const match = matchFolder(tokens, chain.folded, () => foldedNames(chain).slice(0, -1));
  if (match <= 0) return null;
  return {
    path,
    name: context.ops.base(path),
    depth,
    match,
    besideProjects: false,
    hasGit: false,
  };
}
