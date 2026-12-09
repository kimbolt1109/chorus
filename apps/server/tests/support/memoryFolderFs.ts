import { createPathOps, type PathOps } from "@/domain/folders/folderPaths.js";
import type {
  FolderDirEntry,
  FolderFlavor,
  FolderFs,
  FolderStat,
  KnownFolders,
} from "@/domain/folders/folderPorts.js";

interface MemoryNode {
  path: string;
  kind: "dir" | "file" | "link";
  mtimeMs: number;
  denied: boolean;
  /** A link that leads to a folder; null is a link to nowhere. */
  linkTo: string | null;
  children: Map<string, string>;
}

export interface MemoryFolderFsOptions {
  flavor?: FolderFlavor;
  home?: string;
  /** Folders; their parents are created too. */
  dirs?: readonly string[];
  files?: readonly string[];
  /** Folders that exist but refuse to be listed (EACCES). */
  denied?: readonly string[];
  /** Links and junctions, by path, with the folder each one leads to (null for a dead link). */
  links?: Readonly<Record<string, string | null>>;
  /** Last-changed times in epoch ms, by path. */
  mtimes?: Readonly<Record<string, number>>;
  drives?: readonly string[];
  known?: Partial<KnownFolders>;
  /** Called once per `readDir`, with the path asked for. */
  onRead?: (path: string) => void;
  /** Makes each `readDir` wait this long, in real milliseconds. */
  readDelayMs?: number;
}

/** A folder tree held in memory, standing in for the disk in unit tests. */
export class MemoryFolderFs implements FolderFs {
  readonly flavor: FolderFlavor;
  /** Every path `readDir` was asked for, in order. */
  readonly reads: string[] = [];
  private readonly ops: PathOps;
  private readonly home: string;
  private readonly nodes = new Map<string, MemoryNode>();
  private readonly driveList: readonly string[];
  private readonly known: KnownFolders;
  private readonly onRead: ((path: string) => void) | undefined;
  private readonly readDelayMs: number;

  constructor(options: MemoryFolderFsOptions = {}) {
    this.flavor = options.flavor ?? "win32";
    this.ops = createPathOps(this.flavor);
    this.home = options.home ?? (this.flavor === "win32" ? "C:\\Users\\me" : "/home/me");
    this.driveList = options.drives ?? (this.flavor === "win32" ? ["C:\\"] : ["/"]);
    this.known = {
      desktop: null,
      documents: null,
      downloads: null,
      oneDrive: [],
      ...options.known,
    };
    this.onRead = options.onRead;
    this.readDelayMs = options.readDelayMs ?? 0;

    for (const drive of this.driveList) this.ensureDir(drive);
    this.ensureDir(this.home);
    for (const dir of options.dirs ?? []) this.ensureDir(dir);
    for (const file of options.files ?? []) this.addEntry(file, "file");
    for (const [path, target] of Object.entries(options.links ?? {})) {
      this.addEntry(path, "link").linkTo = target;
    }
    for (const path of options.denied ?? []) this.ensureDir(path).denied = true;
    for (const [path, mtimeMs] of Object.entries(options.mtimes ?? {})) {
      const node = this.nodes.get(this.ops.key(path));
      if (node !== undefined) node.mtimeMs = mtimeMs;
    }
  }

  homeDir(): string {
    return this.home;
  }

  async readDir(path: string): Promise<FolderDirEntry[]> {
    this.reads.push(path);
    this.onRead?.(path);
    if (this.readDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.readDelayMs));
    }
    const node = this.nodes.get(this.ops.key(path));
    if (node === undefined) throw errorWithCode("ENOENT", path);
    if (node.denied) throw errorWithCode("EACCES", path);
    if (node.kind === "file") throw errorWithCode("ENOTDIR", path);
    return [...node.children.entries()].map(([name, key]) => {
      const child = this.nodes.get(key);
      return {
        name,
        isDirectory: child?.kind === "dir",
        isSymbolicLink: child?.kind === "link",
      };
    });
  }

  async stat(path: string): Promise<FolderStat | null> {
    let node = this.nodes.get(this.ops.key(path));
    if (node?.kind === "link") {
      node = node.linkTo === null ? undefined : this.nodes.get(this.ops.key(node.linkTo));
    }
    // Like the real disk: a folder that refuses to be listed can still be looked at.
    if (node === undefined) return null;
    return {
      isDirectory: node.kind === "dir",
      isFile: node.kind === "file",
      mtimeMs: node.mtimeMs,
    };
  }

  async drives(): Promise<string[]> {
    return [...this.driveList];
  }

  async knownFolders(): Promise<KnownFolders> {
    return this.known;
  }

  private ensureDir(path: string): MemoryNode {
    const key = this.ops.key(path);
    const existing = this.nodes.get(key);
    if (existing !== undefined) return existing;
    const node: MemoryNode = {
      path: this.ops.resolveInput(path, this.home),
      kind: "dir",
      mtimeMs: 0,
      denied: false,
      linkTo: null,
      children: new Map(),
    };
    this.nodes.set(key, node);
    const parent = this.ops.parent(node.path);
    if (parent !== null) {
      this.ensureDir(parent).children.set(this.ops.base(node.path), key);
    }
    return node;
  }

  private addEntry(path: string, kind: "file" | "link"): MemoryNode {
    const node = this.ensureDir(path);
    node.kind = kind;
    return node;
  }
}

function errorWithCode(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}
