import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

/** The name says nothing to an agent that looks at the path it works in. */
const PREFIX = "ws-";

/**
 * The temporary folders of one experiment, each for one copy of a project. `file` lists those in use:
 * after a crash they would lie, perhaps with the answer in them, beside the folders of later agents.
 */
export function createWorkFolders(file) {
  const read = () => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  };
  const write = (dirs) => {
    if (dirs.length === 0) rmSync(file, { force: true });
    else writeFileSync(file, JSON.stringify(dirs, null, 2));
  };
  const create = () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), PREFIX)));
    write([...read(), dir]);
    return dir;
  };
  /** Windows may hold a file for a moment after its program ended; a leftover folder stops nothing. */
  const remove = (dir) => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      write(read().filter((other) => other !== dir));
    } catch {
      process.stderr.write(`Could not remove the temporary folder ${dir}\n`);
    }
  };
  const removeLeftovers = () => {
    const ours = read().filter((dir) => isAbsolute(dir) && basename(dir).startsWith(PREFIX));
    write(ours);
    for (const dir of ours) remove(dir);
  };
  return { create, remove, removeLeftovers };
}
