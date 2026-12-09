import type {
  FolderBrowseParams,
  FolderBrowseResult,
  FolderSearchParams,
  FolderSearchResult,
} from "@chorus/core";

/** How this machine spells paths: `C:\Users\me` on Windows, `/home/me` elsewhere. */
export type FolderFlavor = "win32" | "posix";

export interface FolderDirEntry {
  name: string;
  isDirectory: boolean;
  /** A symbolic link or a Windows junction: whether it leads to a folder is unknown. */
  isSymbolicLink: boolean;
}

export interface FolderStat {
  isDirectory: boolean;
  isFile: boolean;
  mtimeMs: number;
}

/** Folders the operating system names for the user, already resolved to real paths. */
export interface KnownFolders {
  desktop: string | null;
  documents: string | null;
  downloads: string | null;
  /** Every OneDrive folder that exists, each with the name it shows in Explorer. */
  oneDrive: string[];
}

/**
 * The only way the folder picker touches the disk. An in-memory tree stands in for it in unit
 * tests; `infrastructure/folders` implements it with `node:fs`.
 */
export interface FolderFs {
  readonly flavor: FolderFlavor;
  homeDir(): string;
  /** Lists one folder. Rejects when it cannot be read; the error may carry a Node `code`. */
  readDir(path: string): Promise<FolderDirEntry[]>;
  /** Follows links. Null when the path does not exist or cannot be read. */
  stat(path: string): Promise<FolderStat | null>;
  /** Drive roots that exist (`C:\`); the single root `/` elsewhere. */
  drives(): Promise<string[]>;
  knownFolders(): Promise<KnownFolders>;
}

/** What `api/rpcRouter.ts` calls. Host session only: the router refuses paired devices. */
export interface FolderServicePort {
  browse(params: FolderBrowseParams): Promise<FolderBrowseResult>;
  /**
   * A newer search with the same `callerKey` cancels an older one still running; the older call
   * then returns no hits and `partial: true`.
   */
  search(params: FolderSearchParams, callerKey: string): Promise<FolderSearchResult>;
}
