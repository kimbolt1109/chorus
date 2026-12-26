import { createHash, randomUUID } from "node:crypto";
import { copyFile, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const KEPT = "chorus-index-";
const UNFINISHED = `${KEPT}tmp-`;
const ABANDONED_MS = 60 * 60 * 1000;
/**
 * Git trusts size and time only for files older than the index itself, and reads the others. The
 * kept index is dated this long before its snapshot began, so a file edited while git was reading
 * it, or twice within one tick of the clock, is read again by the next snapshot.
 */
const DATED_BACK_S = 2;

/**
 * The index of a worktree's last snapshot, in that worktree's own git directory. It holds the size
 * and time of every file git has read, so the next snapshot reads only the files that changed.
 *
 * Its name says under which settings the files were read: the same file becomes another blob when a
 * line ending or filter setting changes. Attribute files that are ignored, or that belong to the
 * user or the system instead of the repository, are not part of the name.
 *
 * Snapshots of one worktree may run at once: each works on its own copy, and a rename puts the
 * whole result in place. Keeping one only saves time, so a failure to do so is no failure.
 */
export class KeptIndex {
  private constructor(
    private readonly gitDir: string,
    private readonly settings: string,
    private readonly unfinished: string,
    private readonly startedAtMs: number,
  ) {}

  /** Null when the git directory cannot be read or written. Call `close` when done. */
  static async open(git: ToolRunner, cwd: string): Promise<KeptIndex | null> {
    try {
      const [paths, config] = await Promise.all([
        git.run(["rev-parse", "--absolute-git-dir", "--git-path", "info/attributes"], { cwd }),
        git.run(["config", "-z", "--get-regexp", "^(core|filter)\\."], { cwd, okCodes: [0, 1] }),
      ]);
      const [gitDir = "", attributes = ""] = paths.stdout.split("\n");
      const own = await readFile(resolve(cwd, attributes), "utf8").catch(() => "");
      const unfinished = join(gitDir, `${UNFINISHED}${randomUUID().slice(0, 8)}`);
      // The time the disk gives a new file, which on a network share is another computer's clock.
      await writeFile(unfinished, "");
      const { mtimeMs } = await stat(unfinished);
      return new KeptIndex(gitDir, shortHash(`${config.stdout}\0${own}`), unfinished, mtimeMs);
    } catch {
      return null;
    }
  }

  /** Copies the last index to `target`. Returns the attributes it was read under, or null. */
  async copyTo(target: string): Promise<string | null> {
    const prefix = `${KEPT}${this.settings}-`;
    const name = (await readdir(this.gitDir)).find((entry) => entry.startsWith(prefix));
    if (name === undefined) return null;
    const file = join(this.gitDir, name);
    const { mtime } = await stat(file);
    await copyFile(file, target);
    await utimes(target, mtime, mtime);
    return name.slice(prefix.length);
  }

  /** Puts the index of a finished snapshot in place of the last one. */
  async replaceWith(source: string, attributes: string): Promise<void> {
    const name = `${KEPT}${this.settings}-${attributes}`;
    const datedAt = Math.floor(this.startedAtMs / 1000) - DATED_BACK_S;
    try {
      await copyFile(source, this.unfinished);
      await utimes(this.unfinished, datedAt, datedAt);
      await rename(this.unfinished, join(this.gitDir, name));
      await this.removeOthers(name);
    } catch {
      // The next snapshot reads every file again.
    }
  }

  async close(): Promise<void> {
    await rm(this.unfinished, { force: true }).catch(() => undefined);
  }

  private async removeOthers(current: string): Promise<void> {
    for (const name of await readdir(this.gitDir)) {
      if (!name.startsWith(KEPT) || name === current) continue;
      const file = join(this.gitDir, name);
      const inUse =
        name.startsWith(UNFINISHED) && this.startedAtMs - (await stat(file)).mtimeMs < ABANDONED_MS;
      if (!inUse) await rm(file, { force: true });
    }
  }
}

/** Identifies the attribute files that the index `env` names holds. */
export async function attributesIn(
  git: ToolRunner,
  cwd: string,
  env: Record<string, string>,
): Promise<string> {
  const listed = await git.run(["ls-files", "-s", "-z", "--", ":(top,glob)**/.gitattributes"], {
    cwd,
    env,
  });
  return shortHash(listed.stdout);
}

function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}
