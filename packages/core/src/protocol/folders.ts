import { z } from "zod";

/** One directory the Add project picker can show. Never a file. */
export const FolderEntrySchema = z.object({
  name: z.string(),
  /** Absolute path in the host's own spelling (`C:\Users\me\code` on Windows). */
  path: z.string().min(1),
  isGitRepo: z.boolean(),
  /** True when a project at exactly this path already exists in Uriel. */
  isProject: z.boolean(),
});
export type FolderEntry = z.infer<typeof FolderEntrySchema>;

/** A starting point for browsing: the home folder, a drive, a folder that holds projects. */
export const FolderPlaceSchema = FolderEntrySchema.extend({
  kind: z.enum(["home", "desktop", "documents", "downloads", "drive", "projects"]),
});
export type FolderPlace = z.infer<typeof FolderPlaceSchema>;

export const FolderBrowseParamsSchema = z.object({
  /** The folder to list; null lists the places (home, drives, folders that hold projects). */
  path: z.string().min(1).nullable(),
  /** Keeps only entries whose name starts with this, ignoring case: typing a path ahead. */
  prefix: z.string().max(260).optional(),
  /** At most this many entries (default 200). */
  limit: z.number().int().min(1).max(500).optional(),
});
export type FolderBrowseParams = z.infer<typeof FolderBrowseParamsSchema>;

export const FolderBrowseResultSchema = z.object({
  /** The folder listed, normalised; null for the places list. */
  path: z.string().nullable(),
  /** The folder above `path`; null at a drive root and for the places list. */
  parent: z.string().nullable(),
  /** Whether `path` itself is the top of a Git repository. */
  isGitRepo: z.boolean(),
  entries: z.array(FolderEntrySchema),
  /** Filled only when `path` is null. */
  places: z.array(FolderPlaceSchema),
  /** True when more entries matched than `limit` allowed. */
  truncated: z.boolean(),
});
export type FolderBrowseResult = z.infer<typeof FolderBrowseResultSchema>;

export const FolderSearchParamsSchema = z.object({
  query: z.string().trim().min(1).max(200),
  /** At most this many hits (default 20). */
  limit: z.number().int().min(1).max(50).optional(),
});
export type FolderSearchParams = z.infer<typeof FolderSearchParamsSchema>;

export const FolderHitSchema = FolderEntrySchema.extend({
  /** The folder that holds this one. */
  parent: z.string(),
  /** Higher is better; only comparable inside one result list. */
  score: z.number(),
});
export type FolderHit = z.infer<typeof FolderHitSchema>;

export const FolderSearchResultSchema = z.object({
  hits: z.array(FolderHitSchema),
  /** True when the scan stopped at its time or folder budget before it covered every root. */
  partial: z.boolean(),
  tookMs: z.number().nonnegative(),
});
export type FolderSearchResult = z.infer<typeof FolderSearchResultSchema>;
