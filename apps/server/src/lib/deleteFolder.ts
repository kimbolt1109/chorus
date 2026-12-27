import { lstat, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const TRIES = 10;
const RETRY_MS = 1_000;

/**
 * Deletes a folder with everything in it, however long its paths are. A link in it is deleted, never
 * followed, and a link in its place is left alone. What is in use is tried again for about ten
 * seconds, and all the rest goes. Rejects when something is left, or was never there.
 */
export async function deleteFolder(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) return;
  for (let left = TRIES; ; left -= 1) {
    try {
      await deleteWhatGoes(path);
      return;
    } catch (error) {
      if (left <= 1) throw error;
    }
    await setTimeout(RETRY_MS, undefined, { ref: false });
  }
}

/**
 * Rejects with the first failure, once everything was tried.
 *
 * One folder at a time: a single recursive `rm` hands every file to Node's few file threads at once,
 * and all other file access of the server then waits for seconds.
 */
async function deleteWhatGoes(path: string): Promise<void> {
  const failures: unknown[] = [];
  const attempt = (work: Promise<void>) => work.catch((error: unknown) => failures.push(error));
  const files: string[] = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const inner = join(path, entry.name);
    if (entry.isDirectory()) await attempt(deleteWhatGoes(inner));
    else files.push(inner);
  }
  await Promise.all(files.map((file) => attempt(rm(file, { force: true }))));
  if (failures.length > 0) throw failures[0];
  await rmdir(path);
}
