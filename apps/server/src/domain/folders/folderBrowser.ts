import {
  ValidationError,
  type FolderBrowseParams,
  type FolderBrowseResult,
  type FolderEntry,
  type FolderPlace,
} from "@chorus/core";

import { mapConcurrent, projectKeys, projectParents, type FolderContext } from "./folderContext.js";
import { foldName } from "./folderMatch.js";

const DEFAULT_BROWSE_LIMIT = 200;
const MAX_PLACES_FROM_PROJECTS = 6;
const STAT_CONCURRENCY = 24;
const NEVER_LISTED: ReadonlySet<string> = new Set([
  "node_modules",
  "$recycle.bin",
  "system volume information",
]);

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Lists the subfolders of one folder, or the places to start from when `path` is null. */
export async function browseFolders(
  context: FolderContext,
  params: FolderBrowseParams,
): Promise<FolderBrowseResult> {
  if (params.path === null) return browsePlaces(context);
  const { fs, ops } = context;

  const requested = ops.resolveInput(params.path, fs.homeDir());
  const info = await fs.stat(requested).catch(() => null);
  if (info === null) throw new ValidationError(`Folder not found: ${requested}`);
  // A path that names a file lists the folder that holds it.
  const folder = info.isDirectory ? requested : (ops.parent(requested) ?? requested);

  let entries;
  try {
    entries = await fs.readDir(folder);
  } catch (error) {
    throw new ValidationError(`Cannot open ${folder}: ${describeReadError(error)}`, {
      cause: error,
    });
  }

  const prefix = foldName(params.prefix ?? "");
  const showDotFolders = prefix.startsWith(".");
  const wanted: string[] = [];
  const unresolved: string[] = [];
  for (const entry of entries) {
    const folded = foldName(entry.name);
    if (NEVER_LISTED.has(folded)) continue;
    if (entry.name.startsWith(".") && !showDotFolders) continue;
    if (prefix !== "" && !folded.startsWith(prefix)) continue;
    if (entry.isDirectory) wanted.push(entry.name);
    else if (entry.isSymbolicLink) unresolved.push(entry.name);
  }
  // A link or junction counts when it leads to a folder; one that is denied is skipped quietly.
  const resolved = await mapConcurrent(unresolved, STAT_CONCURRENCY, async (name) => {
    const stat = await fs.stat(ops.join(folder, name)).catch(() => null);
    return stat?.isDirectory === true ? name : null;
  });
  for (const name of resolved) if (name !== null) wanted.push(name);

  wanted.sort((left, right) => collator.compare(left, right) || (left < right ? -1 : 1));
  const limit = params.limit ?? DEFAULT_BROWSE_LIMIT;
  const shown = wanted.slice(0, limit);

  const projects = projectKeys(context);
  const listed = await mapConcurrent(shown, STAT_CONCURRENCY, async (name) => {
    const path = ops.join(folder, name);
    return toEntry(context, name, path, projects);
  });

  return {
    path: folder,
    parent: ops.parent(folder),
    isGitRepo: entries.some((entry) => entry.name === ".git"),
    entries: listed,
    places: [],
    truncated: wanted.length > shown.length,
  };
}

async function toEntry(
  context: FolderContext,
  name: string,
  path: string,
  projects: ReadonlySet<string>,
): Promise<FolderEntry> {
  const git = await context.fs.stat(context.ops.join(path, ".git")).catch(() => null);
  return { name, path, isGitRepo: git !== null, isProject: projects.has(context.ops.key(path)) };
}

async function browsePlaces(context: FolderContext): Promise<FolderBrowseResult> {
  const { fs, ops } = context;
  const home = fs.homeDir();
  const known = await fs.knownFolders();
  const drives = await fs.drives();

  const candidates: Array<{ name: string; path: string; kind: FolderPlace["kind"] }> = [
    { name: "Home", path: home, kind: "home" },
    { name: "Desktop", path: known.desktop ?? ops.join(home, "Desktop"), kind: "desktop" },
    { name: "Documents", path: known.documents ?? ops.join(home, "Documents"), kind: "documents" },
    { name: "Downloads", path: known.downloads ?? ops.join(home, "Downloads"), kind: "downloads" },
    ...known.oneDrive.map((path) => ({ name: ops.base(path), path, kind: "home" as const })),
    ...projectParents(context)
      .slice(0, MAX_PLACES_FROM_PROJECTS)
      .map((path) => ({ name: ops.base(path), path, kind: "projects" as const })),
    ...drives.map((path) => ({ name: ops.base(path), path, kind: "drive" as const })),
  ];

  const seen = new Set<string>();
  const unique = candidates.filter((candidate) => {
    const key = ops.key(candidate.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const projects = projectKeys(context);
  const checked = await mapConcurrent(unique, STAT_CONCURRENCY, async (candidate) => {
    const stat = await fs.stat(candidate.path).catch(() => null);
    if (stat?.isDirectory !== true) return null;
    const entry = await toEntry(context, candidate.name, candidate.path, projects);
    return { ...entry, kind: candidate.kind };
  });

  return {
    path: null,
    parent: null,
    isGitRepo: false,
    entries: [],
    places: checked.filter((place): place is FolderPlace => place !== null),
    truncated: false,
  };
}

function describeReadError(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  if (code === "EACCES" || code === "EPERM") return "access denied";
  if (code === "ENOENT") return "the folder is gone";
  if (code === "ENOTDIR") return "not a folder";
  return "it cannot be read";
}
