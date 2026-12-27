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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { holdOpen } from "@tests/support/holdOpen.js";
import { recordingLogger } from "@tests/support/loggers.js";

import { DeletedWorktrees, isRemains } from "./deletedWorktrees.js";

describe("the files of deleted worktrees", () => {
  let root: string;
  const { logger, entries } = recordingLogger();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chorus-deleted-"));
    entries.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  function worktreeAt(path: string): string {
    mkdirSync(join(path, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(path, "node_modules", "pkg", "index.js"), "1\n");
    writeFileSync(join(path, "README.md"), "1\n");
    writeFileSync(join(path, ".git"), "gitdir: elsewhere\n");
    return path;
  }

  const movedWorktree = (deleted: DeletedWorktrees) => worktreeAt(deleted.freePath());
  const filesIn = (path: string) => readdirSync(path, { recursive: true }).map(String).sort();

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

  it("are taken out whole, and put back when git does not remove the worktree", async () => {
    const deleted = new DeletedWorktrees(root, logger);
    const path = worktreeAt(join(root, "team-1"));
    const before = filesIn(path);

    const aside = await deleted.takeFiles(path);
    expect(existsSync(path)).toBe(false);
    expect(filesIn(aside)).toEqual(before);

    await deleted.putBack(aside, path);
    expect(filesIn(path)).toEqual(before);
    expect(existsSync(aside)).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "are taken out but for the .git file and what a program has open, and put back beside those",
    async () => {
      const deleted = new DeletedWorktrees(root, logger);
      const path = worktreeAt(join(root, "held"));
      mkdirSync(join(path, "node_modules", "tool"));
      writeFileSync(join(path, "node_modules", "tool", "index.js"), "1\n");
      const before = filesIn(path);
      const release = await holdOpen(join(path, "node_modules", "tool"), 60_000);

      try {
        const aside = await deleted.takeFiles(path);
        expect(filesIn(path)).toEqual([".git", "node_modules", join("node_modules", "tool")]);
        expect(filesIn(aside)).toContain(join("node_modules", "tool", "index.js"));

        await deleted.putBack(aside, path);
        expect(filesIn(path)).toEqual(before);
        expect(existsSync(aside)).toBe(false);
      } finally {
        await release();
      }
    },
  );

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

  describe("what git left of a worktree it removed", () => {
    const names = (folder: string) => readdirSync(join(root, folder), { recursive: true }).sort();
    const waiting = () => readdirSync(join(root, ".deleted"));

    function leftIn(folder: string): string {
      const path = join(root, folder);
      for (const part of ["node_modules/big", "node_modules/tool", "src"]) {
        mkdirSync(join(path, part), { recursive: true });
        writeFileSync(join(path, part, "index.js"), "1\n");
      }
      return path;
    }

    it("frees its path at once, and is deleted with the folder of its run", async () => {
      const deleted = new DeletedWorktrees(root, logger);
      const path = leftIn("team-1/alpha");

      await deleted.takeRemains(path);

      expect(existsSync(path)).toBe(false);
      await vi.waitFor(() => expect(waiting()).toEqual([]));
      expect(readdirSync(root)).toEqual([".deleted"]);
      expect(entries).toEqual([]);
    });

    it.runIf(process.platform === "win32")(
      "stays only where a program has it open, and goes once that has ended",
      async () => {
        const path = leftIn("team-1/alpha");
        const release = await holdOpen(join(path, "node_modules", "tool"), 60_000);
        const server = new DeletedWorktrees(root, logger);
        try {
          await server.takeRemains(path);
          expect(names("team-1/alpha")).toEqual([
            ".uriel-removed",
            "node_modules",
            join("node_modules", "tool"),
          ]);
          expect(await isRemains(path)).toBe(true);
          await new DeletedWorktrees(root, logger).deleteLeftBehind();
          expect(existsSync(path)).toBe(true);
        } finally {
          await release();
        }

        await vi.waitFor(() => expect(readdirSync(root)).toEqual([".deleted"]), 10_000);
        await vi.waitFor(() => expect(waiting()).toEqual([]), 10_000);
      },
      30_000,
    );

    it("is all that a start deletes: other folders may hold work that is in no copy", async () => {
      writeFileSync(join(leftIn("team-1/removed"), ".uriel-removed"), "by an earlier server\n");
      writeFileSync(join(leftIn("thread-2"), ".uriel-removed"), "by an earlier server\n");
      leftIn("team-1/alpha.kept-0ab1c2d3");
      leftIn("team-1/beta");
      leftIn("thread-1");
      const inUse = leftIn("team-1/gamma");
      writeFileSync(join(inUse, ".git"), "gitdir: elsewhere\n");
      writeFileSync(join(inUse, ".uriel-removed"), "written by an agent\n");

      await new DeletedWorktrees(root, logger).deleteLeftBehind();

      expect(readdirSync(root).sort()).toEqual([".deleted", "team-1", "thread-1"]);
      expect(readdirSync(join(root, "team-1")).sort()).toEqual([
        "alpha.kept-0ab1c2d3",
        "beta",
        "gamma",
      ]);
      expect(names("team-1/gamma")).toContain(join("src", "index.js"));
      expect(waiting()).toEqual([]);
    });

    it("is not looked for behind a link that took the place of the worktree", async () => {
      const elsewhere = leftIn("elsewhere");
      const path = join(root, "team-1", "alpha");
      mkdirSync(dirname(path));
      symlinkSync(elsewhere, path, "junction");

      await new DeletedWorktrees(root, logger).takeRemains(path);

      expect(names("elsewhere")).toContain(join("src", "index.js"));
      expect(names("elsewhere")).not.toContain(".uriel-removed");
    });
  });

  it("owns only what is below the folder of Uriel's worktrees", () => {
    const deleted = new DeletedWorktrees(join(root, "worktrees"), logger);
    expect(deleted.owns(join(root, "worktrees", "team-1", "alpha"))).toBe(true);
    expect(deleted.owns(join(root, "worktrees"))).toBe(false);
    expect(deleted.owns(join(root, "worktrees-of-the-owner", "alpha"))).toBe(false);
  });
});
