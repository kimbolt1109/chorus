import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { setTimeout } from "node:timers/promises";

import { deleteFolder } from "@/lib/deleteFolder.js";
import type { Logger } from "@/lib/logger.js";

import { worktreePathKey } from "./threadWorkspace.js";

/** Lies in what is left of a removed worktree. Only a folder that has it may be deleted unasked. */
const REMAINS_MARK = ".uriel-removed";
const MARK_TEXT =
  "Uriel removed this worktree. What is left of it was in use and will be deleted.\n";
/** Starts the name of the folder that holds the worktrees of one team run. */
const RUN_FOLDER = "team-";
/** A program that is just closing, such as the agent's, lets go within this time. */
const MOVE_TRIES = 10;
const MOVE_RETRY_MS = 1_000;

/**
 * Whether `path` is what is left of a worktree that was removed after its files had been saved. A
 * folder with a `.git` is in use, whatever file an agent wrote in it.
 */
export async function isRemains(path: string): Promise<boolean> {
  const names = await namesIn(path);
  return names.includes(REMAINS_MARK) && !names.includes(".git");
}

/**
 * Where the files of removed worktrees wait until they are deleted. With installed dependencies that
 * takes minutes, longer than a client waits for an answer.
 */
export class DeletedWorktrees {
  private readonly folder: string;
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly worktreesDir: string,
    private readonly logger: Logger,
  ) {
    this.folder = join(worktreesDir, ".deleted");
  }

  /** Where the next worktree can be moved to. */
  freePath(): string {
    return join(this.folder, randomUUID());
  }

  /**
   * Moves the files of a worktree out that git is about to remove, so that git has only its record to
   * delete: with installed dependencies the files take it minutes, in which no other worktree of the
   * repository could be made. When a program has one open, that one stays, and `.git` with it.
   * Answers with where the files are, for `deleteFiles` or `putBack`.
   */
  async takeFiles(path: string): Promise<string> {
    const aside = this.freePath();
    await mkdir(this.folder, { recursive: true });
    try {
      if (!(await isMoved(path, aside))) await moveParts(path, aside, [".git"]);
    } catch (error) {
      this.logger.warn("some files are left for git to delete", { path, error });
    }
    return aside;
  }

  /** Undoes `takeFiles`, for a worktree that git did not remove after all. */
  async putBack(aside: string, path: string): Promise<void> {
    if (!(await isMoved(aside, path))) await moveParts(aside, path);
  }

  /** Whether `path` is below the folder in which Uriel makes its worktrees. */
  owns(path: string): boolean {
    return worktreePathKey(path).startsWith(`${worktreePathKey(this.worktreesDir)}${sep}`);
  }

  /** Deletes the files at `path` after those of earlier calls. Never rejects; a failure is logged. */
  deleteFiles(path: string): Promise<void> {
    this.work = this.work.then(async () => {
      try {
        await deleteFolder(path);
      } catch (error) {
        this.logger.warn("could not delete the files of a removed worktree", { path, error });
      }
    });
    return this.work;
  }

  /**
   * Call with what git left of a worktree it has forgotten, and only when the work in it is saved.
   * The files are moved out at once and deleted afterwards. What a program has open stays where it
   * is, marked, until that program ends or Uriel starts again. Never rejects; a failure is logged.
   */
  async takeRemains(path: string): Promise<void> {
    try {
      if ((await lstat(path).catch(() => null))?.isDirectory() !== true) return;
      await writeFile(join(path, REMAINS_MARK), MARK_TEXT);
      if (await this.moveWhole(path)) return;
      const aside = this.freePath();
      await moveParts(path, aside, [REMAINS_MARK]);
      void this.deleteFiles(aside);
      void this.moveLater(path);
    } catch (error) {
      this.logger.warn("could not clear what is left of a removed worktree", { path, error });
    }
  }

  /** Tries once more for all remains in `folder` that a program had open. */
  async takeRemainsIn(folder: string): Promise<void> {
    for (const name of await namesIn(folder)) {
      const path = join(folder, name);
      if (await isRemains(path)) await this.moveWhole(path);
    }
  }

  /** Call at startup: deletes what an earlier server had not finished deleting. */
  async deleteLeftBehind(): Promise<void> {
    for (const name of await namesIn(this.folder)) void this.deleteFiles(join(this.folder, name));
    await this.takeRemainsIn(this.worktreesDir);
    for (const name of await namesIn(this.worktreesDir)) {
      if (name.startsWith(RUN_FOLDER)) await this.takeRemainsIn(join(this.worktreesDir, name));
    }
    await this.work;
  }

  /** In one step or not at all, so that it never takes files of a new worktree at the same path. */
  private async moveWhole(path: string): Promise<boolean> {
    const aside = this.freePath();
    try {
      await mkdir(this.folder, { recursive: true });
      await rename(path, aside);
    } catch {
      return false;
    }
    void this.deleteFiles(aside);
    // The folder of a run goes with the last thing in it.
    await rmdir(dirname(path)).catch(() => undefined);
    return true;
  }

  private async moveLater(path: string): Promise<void> {
    for (let left = MOVE_TRIES; left > 0; left -= 1) {
      await setTimeout(MOVE_RETRY_MS, undefined, { ref: false });
      if (!(await isRemains(path)) || (await this.moveWhole(path))) return;
    }
    this.logger.info("part of a removed worktree is still in use", { path });
  }
}

/** Moves what is not in use, but for `staying`. A folder in use stays, and so do those it is in. */
async function moveParts(from: string, to: string, staying: readonly string[] = []): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (staying.includes(entry.name)) continue;
    const [inner, target] = [join(from, entry.name), join(to, entry.name)];
    if (!(await isMoved(inner, target)) && entry.isDirectory()) await moveParts(inner, target);
  }
  await rmdir(from).catch(() => undefined);
}

function isMoved(from: string, to: string): Promise<boolean> {
  return rename(from, to).then(
    () => true,
    () => false,
  );
}

function namesIn(folder: string): Promise<string[]> {
  return readdir(folder).catch(() => []);
}
