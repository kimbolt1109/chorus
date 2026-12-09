import type {
  FolderBrowseParams,
  FolderBrowseResult,
  FolderSearchParams,
  FolderSearchResult,
} from "@chorus/core";

import { browseFolders } from "./folderBrowser.js";
import { DEFAULT_SEARCH_LIMITS, type FolderContext, type SearchLimits } from "./folderContext.js";
import { FolderListings } from "./folderListings.js";
import { createPathOps } from "./folderPaths.js";
import type { FolderFs, FolderServicePort } from "./folderPorts.js";
import { searchFolders } from "./folderSearcher.js";

export interface FolderServiceDeps {
  fs: FolderFs;
  /** Where the owner's existing projects live, read on every call. */
  projectPaths: () => readonly string[];
  /** Epoch milliseconds. */
  now?: () => number;
  /** Replaces parts of the search budget; tests use it to reach a limit cheaply. */
  limits?: Partial<SearchLimits>;
}

/** Finds and lists folders on this computer for the Add project picker. */
export class FolderService implements FolderServicePort {
  private readonly context: FolderContext;
  private readonly searches = new Map<string, AbortController>();

  constructor(deps: FolderServiceDeps) {
    const now = deps.now ?? (() => Date.now());
    this.context = {
      fs: deps.fs,
      ops: createPathOps(deps.fs.flavor),
      listings: new FolderListings(deps.fs, now),
      limits: { ...DEFAULT_SEARCH_LIMITS, ...deps.limits },
      now,
      projectPaths: deps.projectPaths,
    };
  }

  browse(params: FolderBrowseParams): Promise<FolderBrowseResult> {
    return browseFolders(this.context, params);
  }

  async search(params: FolderSearchParams, callerKey: string): Promise<FolderSearchResult> {
    this.searches.get(callerKey)?.abort();
    const controller = new AbortController();
    this.searches.set(callerKey, controller);
    try {
      return await searchFolders(this.context, params, controller.signal);
    } finally {
      if (this.searches.get(callerKey) === controller) this.searches.delete(callerKey);
    }
  }
}
