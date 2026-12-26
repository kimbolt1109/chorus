import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { recordingLogger } from "@tests/support/loggers.js";

import { DeletedWorktrees } from "./deletedWorktrees.js";

describe("the files of deleted worktrees", () => {
  let root: string;
  const { logger, entries } = recordingLogger();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chorus-deleted-"));
    entries.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  function movedWorktree(deleted: DeletedWorktrees): string {
    const path = deleted.freePath();
    mkdirSync(join(path, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(path, "node_modules", "pkg", "index.js"), "1\n");
    writeFileSync(join(path, "README.md"), "1\n");
    return path;
  }

  it("deletes one worktree and leaves the others", async () => {
    const deleted = new DeletedWorktrees(root, logger);
    const [gone, stays] = [movedWorktree(deleted), movedWorktree(deleted)];
    await deleted.deleteFiles(gone);
    expect(readdirSync(dirname(gone))).toEqual([stays.slice(dirname(stays).length + 1)]);
  });

  it("deletes a link to a folder elsewhere, never what is in that folder", async () => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "precious.txt"), "1\n");
    const deleted = new DeletedWorktrees(root, logger);
    const path = movedWorktree(deleted);
    symlinkSync(elsewhere, join(path, "linked"), "junction");
    symlinkSync(elsewhere, join(path, "node_modules", "linked"), "junction");

    await deleted.deleteFiles(path);
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual(["precious.txt"]);
  });

  it("goes on after a worktree that cannot be deleted, and logs that one", async () => {
    const deleted = new DeletedWorktrees(root, logger);
    const path = movedWorktree(deleted);
    await Promise.all([deleted.deleteFiles(deleted.freePath()), deleted.deleteFiles(path)]);
    expect(existsSync(path)).toBe(false);
    expect(entries.map(({ level }) => level)).toEqual(["warn"]);
  });

  it("finishes at startup what an earlier server left behind, and needs no folder to be there", async () => {
    await new DeletedWorktrees(root, logger).deleteLeftBehind();
    const path = movedWorktree(new DeletedWorktrees(root, logger));
    mkdirSync(join(root, "in-use"));

    await new DeletedWorktrees(root, logger).deleteLeftBehind();
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(root).sort()).toEqual([".deleted", "in-use"]);
    expect(entries).toEqual([]);
  });
});
