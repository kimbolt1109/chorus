import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Deletes a folder with everything in it, however long its paths are. A link in it is deleted, never
 * followed, and a link in its place is left alone. A file in use is tried again for about ten seconds.
 * Rejects when something is left, or was never there.
 *
 * One folder at a time: a single recursive `rm` hands every file to Node's few file threads at once,
 * and all other file access of the server then waits for seconds.
 */
export async function deleteFolder(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) return;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await deleteFolder(join(path, entry.name));
  }
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
