import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";

import type {
  FolderDirEntry,
  FolderFs,
  FolderStat,
  KnownFolders,
} from "@/domain/folders/folderPorts.js";

import { readShellFoldersFromRegistry, resolveKnownFolders } from "./knownFolders.js";

const DRIVE_PROBE_TIMEOUT_MS = 800;
const NO_KNOWN_FOLDERS: KnownFolders = {
  desktop: null,
  documents: null,
  downloads: null,
  oneDrive: [],
};

export interface NodeFolderFsOptions {
  platform?: NodeJS.Platform;
  homeDir?: string;
  /** The environment `config.ts` read once and handed down; this module never reads it itself. */
  env: NodeJS.ProcessEnv;
  /** Test seam: replaces running `reg query` for the user shell folders. */
  readRegistry?: () => Promise<Buffer | null>;
}

export interface NodeFolderFs extends FolderFs {
  /** Starts the one-off lookup of Desktop, Documents and Downloads so the first call is quick. */
  warm(): void;
}

/** The answer, or null once `ms` have passed. */
function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    const settle = (value: T | null): void => {
      clearTimeout(timer);
      resolve(value);
    };
    work.then(settle, () => settle(null));
  });
}

/** The real disk behind the folder picker. */
export function createNodeFolderFs(options: NodeFolderFsOptions): NodeFolderFs {
  const platform = options.platform ?? process.platform;
  const env = options.env;
  const home = options.homeDir ?? homedir();
  const isWindows = platform === "win32";
  const readRegistry =
    options.readRegistry ??
    (isWindows ? () => readShellFoldersFromRegistry(env) : () => Promise.resolve(null));

  let known: Promise<KnownFolders> | null = null;
  const knownFolders = (): Promise<KnownFolders> => {
    known ??= (async () => {
      // The usual places answer in a few milliseconds. The registry knows where OneDrive moved
      // Desktop and Documents, but reg.exe can take seconds on a busy PC, so nothing waits for
      // it: its answer replaces this one when it arrives.
      const usual = await resolveKnownFolders({ home, env, readRegistry: async () => null }).catch(
        () => NO_KNOWN_FOLDERS,
      );
      if (isWindows) {
        resolveKnownFolders({ home, env, readRegistry }).then(
          (registered) => {
            known = Promise.resolve(registered);
          },
          () => undefined,
        );
      }
      return usual;
    })();
    return known;
  };

  const statOf = async (path: string): Promise<FolderStat | null> => {
    try {
      const info = await stat(path);
      return { isDirectory: info.isDirectory(), isFile: info.isFile(), mtimeMs: info.mtimeMs };
    } catch {
      return null;
    }
  };

  return {
    flavor: isWindows ? "win32" : "posix",
    homeDir: () => home,
    async readDir(path): Promise<FolderDirEntry[]> {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink(),
      }));
    },
    stat: statOf,
    async drives(): Promise<string[]> {
      if (!isWindows) return ["/"];
      const letters = Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index));
      const probes = await Promise.all(
        letters.map(async (letter) => {
          const root = `${letter}:\\`;
          // A disconnected network drive can hang for seconds; do not wait for it.
          const info = await within(statOf(root), DRIVE_PROBE_TIMEOUT_MS);
          return info?.isDirectory === true ? root : null;
        }),
      );
      return probes.filter((root): root is string => root !== null);
    },
    knownFolders,
    warm() {
      void knownFolders();
    },
  };
}
