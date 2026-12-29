import { lstatSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { createToolRunners } from "@/infrastructure/git-core/gitTools.js";
import { restoreCheckpoint } from "@/infrastructure/git-snapshots/gitRestore.js";

import {
  createNestedRepo,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

/** The owner's own folder, outside the project. */
function ownersFolder(): TempRepo {
  const owners = repoAt(createTempDir("chorus owner "));
  owners.write("a.txt", "the owner's\n");
  owners.write("deep/mine.txt", "hours of work\n");
  return owners;
}

function link(repo: TempRepo, path: string, target: string): void {
  mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
  symlinkSync(target, join(repo.dir, path), "junction");
}

const paths = (links: readonly { path: string }[]) => links.map(({ path }) => path);

const isLink = (repo: TempRepo, path: string) => lstatSync(join(repo.dir, path)).isSymbolicLink();

function expectUntouched(owners: TempRepo): void {
  expect(owners.read("a.txt")).toBe("the owner's\n");
  expect(owners.read("deep/mine.txt")).toBe("hours of work\n");
}

/** As a revert does it: the copy first, then the restore. */
async function putBack(repo: TempRepo) {
  const copy = await git.createCheckpoint(repo.dir, "copy", "before a restore", {
    beforeRestoring: "run-1",
  });
  return { copy, ...(await git.restoreCheckpoint(repo.dir, "run-1")) };
}

// Git takes a junction for a folder; a symbolic link it knows and never goes through.
describe.runIf(process.platform === "win32")("putting files back around a junction", () => {
  it("leaves one made since where the checkpoint has nothing, and names it", async () => {
    const repo = createRepo();
    const owners = ownersFolder();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    link(repo, "shared", owners.dir);
    repo.write("draft.txt", "made since\n");

    const { left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    expect(left).toEqual(["shared"]);
    expect(unlinked).toEqual([]);
    expect(isLink(repo, "shared")).toBe(true);
    expect(repo.exists("draft.txt")).toBe(false);
  });

  it("does so too when the ignore rules changed, also for one in a new folder", async () => {
    const repo = createRepo();
    const owners = ownersFolder();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    link(repo, "shared", owners.dir);
    link(repo, "new/inner", owners.dir);
    repo.write("new/plain.txt", "made since\n");
    repo.write(".gitignore", "shared\nnew\n");

    const { copy, left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    expect(left).toEqual(["new/inner", "shared"]);
    expect(unlinked).toEqual([]);
    expect(isLink(repo, "shared")).toBe(true);
    expect(isLink(repo, "new/inner")).toBe(true);
    expect(repo.exists("new/plain.txt")).toBe(false);
    expect(repo.git("show", `${copy}:new/plain.txt`)).toBe("made since");
    expect(repo.exists(".gitignore")).toBe(false);
  });

  it.each([
    ["files the checkpoint ignores", "*.bin\n", (to: TempRepo) => to.write("deep/big.bin", "1\n")],
    ["a folder whose content it ignores", "/data/*\n", (to: TempRepo) => to.write("a.txt", "1\n")],
    ["another repository", "*.log\n", (to: TempRepo) => createNestedRepo(to, ".")],
    ["nothing", "*.log\n", () => undefined],
  ])("says nothing of one to %s, whether or not the rules changed", async (_, rules, fill) => {
    for (const isChanged of [false, true]) {
      const repo = createRepo();
      repo.write(".gitignore", rules);
      repo.commit("rules");
      await git.createCheckpoint(repo.dir, "run-1", "before");
      const owners = repoAt(createTempDir("chorus owner "));
      fill(owners);
      link(repo, "data", owners.dir);
      repo.write("draft.txt", "made since\n");
      if (isChanged) repo.write(".gitignore", `${rules}*.tmp\n`);

      const { left, unlinked } = await putBack(repo);

      expect({ left, unlinked }).toEqual({ left: [], unlinked: [] });
      expect(isLink(repo, "data")).toBe(true);
      expect(repo.exists("draft.txt")).toBe(false);
    }
  });

  it("leaves a linked node_modules, also when only the ignore rules of now know it", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const owners = repoAt(createTempDir("chorus owner "));
    owners.write("pkg/index.js", "1\n");
    link(owners, "pkg/loop", owners.dir);
    link(repo, "node_modules", owners.dir);
    repo.write(".gitignore", "node_modules\n");

    const { left, unlinked } = await putBack(repo);

    expect(left).toEqual(["node_modules"]);
    expect(unlinked).toEqual([]);
    expect(repo.read("node_modules/pkg/index.js")).toBe("1\n");
  });

  it("takes away one that stands where the checkpoint has a folder, and writes the files", async () => {
    const repo = createRepo();
    repo.write("data/a.txt", "the project's\n");
    repo.write("data/same.txt", "the same in both\n");
    repo.commit("data");
    repo.write("data/new.txt", "not committed\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const owners = ownersFolder();
    owners.write("same.txt", "the same in both\n");
    repo.remove("data");
    link(repo, "data", owners.dir);

    const { left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    expect(isLink(repo, "data")).toBe(false);
    expect(repo.read("data/a.txt")).toBe("the project's\n");
    expect(repo.read("data/same.txt")).toBe("the same in both\n");
    expect(repo.read("data/new.txt")).toBe("not committed\n");
    expect(repo.exists("data/deep")).toBe(false);
    expect(repo.git("status", "--porcelain")).toBe("?? data/new.txt");
    expect(left).toEqual([]);
    expect(paths(unlinked)).toEqual(["data"]);
  });

  it("does so too in the place of a folder that held a link of its own", async () => {
    const repo = createRepo();
    const [then, now] = [ownersFolder(), ownersFolder()];
    repo.write("data/own.txt", "the project's\n");
    link(repo, "data/linked", then.dir);
    await git.createCheckpoint(repo.dir, "run-1", "before");
    rmSync(join(repo.dir, "data/linked"));
    repo.remove("data");
    link(repo, "data", now.dir);

    const { left, unlinked } = await putBack(repo);

    expectUntouched(then);
    expectUntouched(now);
    expect(repo.read("data/own.txt")).toBe("the project's\n");
    expect(left).toEqual([]);
    expect(unlinked).toEqual([
      { path: "data", target: expect.stringContaining(basename(now.dir)) as string },
    ]);
  });

  it("does so when only files were added behind it, and when it leads nowhere", async () => {
    const repo = createRepo();
    repo.write("Data/a.txt", "the owner's\n");
    repo.write("gone/b.txt", "1\n");
    repo.commit("data");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const owners = ownersFolder();
    repo.remove("Data");
    link(repo, "data", owners.dir);
    repo.remove("gone");
    const nowhere = createTempDir("chorus nowhere ");
    link(repo, "gone", nowhere);
    rmSync(nowhere, { recursive: true });

    const { left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    expect(isLink(repo, "data")).toBe(false);
    expect(repo.read("data/a.txt")).toBe("the owner's\n");
    expect(repo.read("gone/b.txt")).toBe("1\n");
    expect(left).toEqual([]);
    expect(paths(unlinked).map((path) => path.toLowerCase())).toEqual(["data", "gone"]);
  });

  it("neither writes nor deletes behind one that was there before the checkpoint", async () => {
    const repo = createRepo();
    const owners = ownersFolder();
    link(repo, "shared", owners.dir);
    await git.createCheckpoint(repo.dir, "run-1", "before");
    owners.write("a.txt", "edited since\n");
    owners.write("deep/new.txt", "made since\n");
    repo.write("README.md", "edited since\n");

    const { left, unlinked } = await putBack(repo);

    expect(owners.read("a.txt")).toBe("edited since\n");
    expect(owners.read("deep/new.txt")).toBe("made since\n");
    expect(repo.read("README.md")).toBe("# readme\n");
    expect(left).toEqual(["shared/a.txt", "shared/deep/new.txt"]);
    expect(unlinked).toEqual([]);
    expect(isLink(repo, "shared")).toBe(true);
  });

  it("leaves an old one that had nothing to show then, also when the ignore rules changed", async () => {
    const repo = createRepo();
    const owners = repoAt(createTempDir("chorus owner "));
    link(repo, "shared", owners.dir);
    await git.createCheckpoint(repo.dir, "run-1", "before");
    owners.write("a.txt", "the owner's\n");
    repo.write(".gitignore", "shared\n");

    expect(await git.restoreCheckpoint(repo.dir, "run-1")).toEqual({
      left: ["shared"],
      unlinked: [],
    });

    expect(owners.read("a.txt")).toBe("the owner's\n");
    expect(isLink(repo, "shared")).toBe(true);
  });

  it.each([
    ["to the same folder", false],
    ["to another one", true],
  ])("leaves one that was there then and was only made again since, %s", async (_, isMoved) => {
    const repo = createRepo();
    const owners = ownersFolder();
    link(repo, "data", owners.dir);
    link(repo, "내 자료/data", owners.dir);
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const next = isMoved ? ownersFolder() : owners;
    for (const path of ["data", "내 자료/data"]) {
      rmSync(join(repo.dir, path));
      link(repo, path, next.dir);
    }
    next.write("a.txt", "newer\n");

    const { left, unlinked } = await putBack(repo);

    expect(left).toEqual(["data/a.txt", "내 자료/data/a.txt"]);
    expect(unlinked).toEqual([]);
    expect(isLink(repo, "data")).toBe(true);
    expect(isLink(repo, "내 자료/data")).toBe(true);
    expect(next.read("a.txt")).toBe("newer\n");
  });

  it("leaves one that came into a folder which was behind a link then", async () => {
    const repo = createRepo();
    const [then, now] = [ownersFolder(), ownersFolder()];
    link(repo, "data", then.dir);
    await git.createCheckpoint(repo.dir, "run-1", "before");
    rmSync(join(repo.dir, "data"));
    link(repo, "data/deep", now.dir);
    now.write("mine.txt", "other work\n");

    const { unlinked } = await putBack(repo);

    expect(unlinked).toEqual([]);
    expect(isLink(repo, "data/deep")).toBe(true);
    expect(now.read("mine.txt")).toBe("other work\n");
    expect(then.read("deep/mine.txt")).toBe("hours of work\n");
  });

  it("leaves it with a checkpoint of an earlier Uriel, which does not say what was a link", async () => {
    const repo = createRepo();
    repo.write("data/a.txt", "the project's\n");
    repo.commit("data");
    const by = "Chorus <chorus@localhost> 1700000000 +0000";
    const tree = repo.git("rev-parse", "HEAD^{tree}");
    repo.write(".git/old", `tree ${tree}\nauthor ${by}\ncommitter ${by}\n\nbefore\n`);
    const commit = repo.git("hash-object", "-t", "commit", "-w", ".git/old");
    repo.git("update-ref", "refs/chorus/checkpoints/run-1", commit);
    const owners = ownersFolder();
    repo.remove("data");
    link(repo, "data", owners.dir);

    const { left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    expect(isLink(repo, "data")).toBe(true);
    expect(left).toEqual(["data/a.txt", "data/deep/mine.txt"]);
    expect(unlinked).toEqual([]);
  });

  it("takes away one that stands where a file is due, or in a folder that does", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "node_modules\n");
    for (const path of ["tool", "hidden", "kit"]) repo.write(path, "a file\n");
    repo.commit("files");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const owners = ownersFolder();
    for (const path of ["tool", "hidden", "kit"]) repo.remove(path);
    link(repo, "tool", owners.dir);
    link(repo, "hidden", owners.dir);
    repo.write(".git/info/exclude", "hidden\n");
    link(repo, "kit/seen", owners.dir);
    link(repo, "kit/node_modules/pkg", owners.dir);

    const { left, unlinked } = await putBack(repo);

    expectUntouched(owners);
    for (const path of ["tool", "hidden", "kit"]) expect(repo.read(path)).toBe("a file\n");
    expect(left).toEqual([]);
    expect(paths(unlinked)).toEqual(["hidden", "kit/node_modules/pkg", "kit/seen", "tool"]);
  });

  it("says where one led that is gone when the restore breaks off after it", async () => {
    const repo = createRepo();
    repo.write("data/a.txt", "the project's\n");
    repo.commit("data");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const owners = ownersFolder();
    repo.remove("data");
    link(repo, "data", owners.dir);
    const { git: real } = createToolRunners({ env: hermeticEnv(), gitPath: gitPathForTests() });
    const full: typeof real = {
      tool: real.tool,
      resolve: () => real.resolve(),
      run: async (args, options) => {
        if (args[0] !== "checkout-index") return real.run(args, options);
        throw new GitError("git checkout-index failed", { stderr: "No space left on device." });
      },
    };

    const error = await restoreCheckpoint(full, repo.dir, "run-1").catch((thrown: Error) => thrown);

    expectUntouched(owners);
    expect(error).toBeInstanceOf(GitError);
    expect((error as Error).message).toMatch(
      /^git checkout-index failed: No space left on device\. Links made since then were taken away, .+: data \(to .+\)\.$/,
    );
    expect((error as Error).message).toContain(basename(owners.dir));
  });

  it("gets through one that leads back into the project", async () => {
    const repo = createRepo();
    repo.write("src/app.ts", "1\n");
    repo.commit("app");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    link(repo, "src/up", repo.dir);
    repo.write("src/app.ts", "2\n");

    await putBack(repo);

    expect(repo.read("src/app.ts")).toBe("1\n");
    expect(repo.read("README.md")).toBe("# readme\n");
  });

  it("keeps the files of a folder that was moved elsewhere and linked back", async () => {
    const repo = createRepo();
    repo.write("data/a.txt", "before\n");
    repo.commit("data");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    const elsewhere = join(createTempDir("chorus elsewhere "), "data");
    renameSync(join(repo.dir, "data"), elsewhere);
    link(repo, "data", elsewhere);
    repo.write("data/a.txt", "after\n");

    await putBack(repo);

    expect(repo.read("data/a.txt")).toBe("before\n");
    expect(repoAt(elsewhere).read("a.txt")).toBe("after\n");
  });
});

describe.runIf(process.platform === "win32")("resetting a worktree with a junction in it", () => {
  it("takes away one that stands where a file or folder of the commit is due, never its files", async () => {
    const repo = createRepo();
    repo.write("data/a.txt", "the project's\n");
    repo.write("tool", "a file\n");
    repo.write("kit", "a file\n");
    repo.commit("data");
    const owners = ownersFolder();
    for (const path of ["data", "tool", "kit"]) repo.remove(path);
    link(repo, "data", owners.dir);
    link(repo, "tool", owners.dir);
    link(repo, "kit/inner", owners.dir);
    link(repo, "new/shared", owners.dir);

    await git.resetWorktreeClean?.(repo.dir);

    expectUntouched(owners);
    expect(isLink(repo, "data")).toBe(false);
    expect(repo.read("data/a.txt")).toBe("the project's\n");
    expect(repo.exists("data/deep")).toBe(false);
    expect(repo.read("tool")).toBe("a file\n");
    expect(repo.read("kit")).toBe("a file\n");
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("also when the folder is only in the commit it goes to, or only in the one it leaves", async () => {
    const repo = createRepo();
    const base = repo.git("rev-parse", "HEAD");
    repo.write("later/a.txt", "the project's\n");
    const later = repo.commit("later");
    const owners = ownersFolder();
    repo.remove("later");
    link(repo, "later", owners.dir);

    await git.resetWorktreeClean?.(repo.dir, { branch: "main", commit: base });
    expectUntouched(owners);

    if (!repo.exists("later")) link(repo, "later", owners.dir);
    await git.resetWorktreeClean?.(repo.dir, { branch: "main", commit: later });
    expectUntouched(owners);
    expect(repo.read("later/a.txt")).toBe("the project's\n");
  });
});
