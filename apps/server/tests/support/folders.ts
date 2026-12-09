import { FolderBrowseResultSchema, FolderSearchResultSchema } from "@chorus/core";
import { vi } from "vitest";

import type { FolderServicePort } from "@/domain/folders/folderPorts.js";

/** A folder service that answers with one fixed folder, for tests of the router and the sockets. */
export function aFolderServiceStub(): FolderServicePort {
  return {
    browse: vi.fn(async (params) =>
      FolderBrowseResultSchema.parse({
        path: params.path,
        parent: null,
        isGitRepo: false,
        entries:
          params.path === null
            ? []
            : [{ name: "app", path: `${params.path}\\app`, isGitRepo: true, isProject: false }],
        places: [],
        truncated: false,
      }),
    ),
    search: vi.fn(async () =>
      FolderSearchResultSchema.parse({
        hits: [
          {
            name: "Side projects",
            path: "C:\\Side projects",
            parent: "C:\\",
            isGitRepo: false,
            isProject: false,
            score: 92,
          },
        ],
        partial: false,
        tookMs: 3,
      }),
    ),
  };
}
