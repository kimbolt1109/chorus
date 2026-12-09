import {
  FolderBrowseParamsSchema,
  FolderSearchParamsSchema,
  ValidationError,
  type FolderBrowseResult,
  type FolderEntry,
  type FolderPlace,
  type FolderSearchResult,
  type ShellSnapshot,
} from "@chorus/core";

const HOME = "C:\\Users\\you";

/** The folders of the demo computer; the `.git` marker makes a folder a repository. */
const DEMO_FOLDERS: readonly string[] = [
  `${HOME}\\Desktop`,
  `${HOME}\\Documents\\Notes`,
  `${HOME}\\Documents\\Taxes`,
  `${HOME}\\Downloads`,
  `${HOME}\\code\\dotfiles\\.git`,
  `${HOME}\\code\\wiki-notes`,
  `${HOME}\\code\\wiki-tools\\.git`,
  "C:\\work\\chorus\\.git",
  "C:\\work\\ledgerline\\.git",
  "C:\\work\\harbor-site\\.git",
  "C:\\work\\sandbox\\.git",
  "C:\\work\\scratch",
  "C:\\Side projects\\recipe-box\\.git",
  "C:\\Side projects\\photo-sorter\\.git",
  "C:\\Side projects\\garden-notes",
  "D:\\Backups\\2026",
  "D:\\Media\\Photos",
];

const PLACES: ReadonlyArray<{ name: string; path: string; kind: FolderPlace["kind"] }> = [
  { name: "work", path: "C:\\work", kind: "projects" },
  { name: "Side projects", path: "C:\\Side projects", kind: "projects" },
  { name: "Home", path: HOME, kind: "home" },
  { name: "Desktop", path: `${HOME}\\Desktop`, kind: "desktop" },
  { name: "Documents", path: `${HOME}\\Documents`, kind: "documents" },
  { name: "Downloads", path: `${HOME}\\Downloads`, kind: "downloads" },
  { name: "C:", path: "C:\\", kind: "drive" },
  { name: "D:", path: "D:\\", kind: "drive" },
];

interface DemoNode {
  name: string;
  path: string;
  isGitRepo: boolean;
  children: Map<string, DemoNode>;
}

function buildTree(): Map<string, DemoNode> {
  const roots = new Map<string, DemoNode>();
  for (const folder of DEMO_FOLDERS) {
    const parts = folder.split("\\");
    const [drive, ...rest] = parts;
    if (drive === undefined) continue;
    let node = roots.get(drive) ?? {
      name: drive,
      path: `${drive}\\`,
      isGitRepo: false,
      children: new Map(),
    };
    roots.set(drive, node);
    let path = drive;
    for (const part of rest) {
      path = `${path}\\${part}`;
      if (part === ".git") {
        node.isGitRepo = true;
        break;
      }
      const child = node.children.get(part) ?? {
        name: part,
        path,
        isGitRepo: false,
        children: new Map(),
      };
      node.children.set(part, child);
      node = child;
    }
  }
  return roots;
}

const ROOTS = buildTree();

function keyOf(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return slashed.toLowerCase();
}

/** `~`, slashes either way, a bare drive and a trailing slash all name the same demo folder. */
function resolve(input: string): DemoNode | null {
  let text = input.trim().replace(/\//g, "\\");
  if (text === "~" || text.startsWith("~\\")) text = HOME + text.slice(1);
  if (/^[A-Za-z]:$/.test(text)) text = `${text}\\`;
  const [drive, ...rest] = text.split("\\").filter((part) => part !== "");
  if (drive === undefined) return null;
  let node =
    [...ROOTS.values()].find((root) => root.name.toLowerCase() === drive.toLowerCase()) ?? null;
  for (const part of rest) {
    node =
      node === null
        ? null
        : ([...node.children.values()].find(
            (child) => child.name.toLowerCase() === part.toLowerCase(),
          ) ?? null);
  }
  return node;
}

function parentOf(path: string): string | null {
  const parts = path.split("\\").filter((part) => part !== "");
  if (parts.length <= 1) return null;
  const up = parts.slice(0, -1);
  return up.length === 1 ? `${up[0]}\\` : up.join("\\");
}

function entryOf(node: DemoNode, shell: ShellSnapshot): FolderEntry {
  const projects = new Set(shell.projects.map((project) => keyOf(project.path)));
  return {
    name: node.name,
    path: node.path,
    isGitRepo: node.isGitRepo,
    isProject: projects.has(keyOf(node.path)),
  };
}

function browse(
  args: Record<string, unknown>,
  shell: ShellSnapshot,
): FolderBrowseResult | undefined {
  const parsed = FolderBrowseParamsSchema.safeParse(args);
  if (!parsed.success) return undefined;
  const { path, prefix, limit } = parsed.data;
  if (path === null) {
    const places = PLACES.flatMap((place) => {
      const node = resolve(place.path);
      return node === null ? [] : [{ ...entryOf(node, shell), name: place.name, kind: place.kind }];
    });
    return { path: null, parent: null, isGitRepo: false, entries: [], places, truncated: false };
  }
  const node = resolve(path);
  if (node === null) throw new ValidationError(`Folder not found: ${path}`);
  const wanted = (prefix ?? "").toLowerCase();
  const all = [...node.children.values()]
    .filter((child) => child.name.toLowerCase().startsWith(wanted))
    .sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" }));
  const shown = all.slice(0, limit ?? 200);
  return {
    path: node.path,
    parent: parentOf(node.path),
    isGitRepo: node.isGitRepo,
    entries: shown.map((child) => entryOf(child, shell)),
    places: [],
    truncated: all.length > shown.length,
  };
}

function search(
  args: Record<string, unknown>,
  shell: ShellSnapshot,
): FolderSearchResult | undefined {
  const parsed = FolderSearchParamsSchema.safeParse(args);
  if (!parsed.success) return undefined;
  const words = parsed.data.query
    .toLowerCase()
    .split(/[\s\\/]+/)
    .filter((word) => word !== "");
  const found: Array<{ node: DemoNode; score: number }> = [];
  const visit = (node: DemoNode, depth: number): void => {
    const name = node.name.toLowerCase();
    if (depth > 0 && words.every((word) => name.includes(word))) {
      const first = words[0] ?? "";
      const score = (name.startsWith(first) ? 80 : 50) + (node.isGitRepo ? 18 : 0) - depth * 2;
      found.push({ node, score });
    }
    for (const child of node.children.values()) visit(child, depth + 1);
  };
  for (const root of ROOTS.values()) visit(root, 0);
  found.sort(
    (left, right) => right.score - left.score || left.node.path.localeCompare(right.node.path),
  );
  const hits = found.slice(0, parsed.data.limit ?? 20).map(({ node, score }) => ({
    ...entryOf(node, shell),
    parent: parentOf(node.path) ?? node.path,
    score,
  }));
  return { hits, partial: false, tookMs: 4 };
}

/**
 * The demo computer's answers to `folders.browse` and `folders.search`, so the Add project picker
 * can be tried in `?demo`. A missing folder throws a ValidationError, like the real server;
 * undefined for any other method.
 */
export function demoFoldersCall(
  method: string,
  args: Record<string, unknown>,
  shell: ShellSnapshot,
): unknown | undefined {
  if (method === "folders.browse") return browse(args, shell);
  if (method === "folders.search") return search(args, shell);
  return undefined;
}
