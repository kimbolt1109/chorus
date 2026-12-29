import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { headCommit } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { createToolRunners } from "@/infrastructure/git-core/gitTools.js";
import {
  snapshotTree,
  stageWorkingTree,
  withTemporaryIndex,
} from "@/infrastructure/git-snapshots/gitSnapshots.js";
import {
  createNestedRepo,
  createRepo,
  createTempDir,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { randomFrom } from "@tests/support/randomFrom.js";

vi.setConfig({ testTimeout: 240_000 });

const { git } = createToolRunners({ env: hermeticEnv(), gitPath: gitPathForTests() });

afterEach(removeTempDirs);

/** The tree as git finds it when it reads every file, which is how each snapshot was once taken. */
function treeReadInFull(cwd: string): Promise<string> {
  return withTemporaryIndex(async (env) => {
    if ((await headCommit(git, cwd)) !== null) await git.run(["read-tree", "HEAD"], { cwd, env });
    await stageWorkingTree(git, cwd, env);
    return (await git.run(["write-tree"], { cwd, env })).stdout.trim();
  });
}

function keptFiles(gitDir: string): string[] {
  return readdirSync(gitDir).filter((name) => name.startsWith("chorus-index-"));
}

/**
 * Git, with `file` edited while it works: written just before the files are read, and written again
 * with other bytes of the same size and the same time just after. The index is written in a later
 * second, so git alone would trust its entry for the file.
 */
function editedDuring(file: string): ToolRunner {
  let edited = false;
  return {
    ...git,
    run: async (args, options) => {
      const [command] = args;
      if (command === "read-tree" && !edited) {
        utimesSync(file, new Date(), new Date());
        await new Promise((resolve) => setTimeout(resolve, 1_010 - (Date.now() % 1_000)));
      }
      const result = await git.run(args, options);
      if (command === "add" && !edited) {
        edited = true;
        sameSizeSameTime(file);
      }
      return result;
    },
  };
}

function sameSizeSameTime(file: string): void {
  const { atime, mtime } = statSync(file);
  const bytes = readFileSync(file);
  bytes[0] = bytes[0] === 0x78 ? 0x79 : 0x78;
  writeFileSync(file, bytes);
  utimesSync(file, atime, mtime);
}

/** Three committed files, and a snapshot that tells which files git read for it. */
function repoThatLogsReads(): { repo: TempRepo; readDuringSnapshot(): Promise<string[]> } {
  const repo = createRepo();
  // A filter runs for each file git reads.
  const log = join(createTempDir("chorus filter "), "read.txt").replaceAll("\\", "/");
  repo.git("config", "filter.log.clean", `echo %f >> '${log}'; cat`);
  repo.write(".gitattributes", "*.txt filter=log\n");
  const names = ["one.txt", "two.txt", "three.txt"];
  for (const name of names) repo.write(name, `${name}\n`);
  repo.commit("files");
  const past = new Date(Date.now() - 60_000);
  for (const name of names) utimesSync(join(repo.dir, name), past, past);
  return {
    repo,
    async readDuringSnapshot() {
      writeFileSync(log, "");
      await snapshotTree(git, repo.dir);
      // Git can read a file it is about to add once more to compare it.
      return [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))].sort();
    },
  };
}

/** Left alone by the random changes, for the edits that land while a snapshot runs. */
const RACING = "racing.txt";

/** Random changes to one repository, of every kind that decides what a snapshot holds. */
class Editor {
  readonly log: string[] = [];
  private readonly below: (below: number) => number;
  private written = 0;

  constructor(
    private readonly repo: TempRepo,
    seed: number,
  ) {
    this.below = randomFrom(seed);
  }

  private pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)] as T;
  }

  private files(folder = ""): string[] {
    return readdirSync(join(this.repo.dir, folder), { withFileTypes: true }).flatMap((entry) => {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if ([".git", "inner", RACING].includes(entry.name)) return [];
      return entry.isDirectory() ? this.files(path) : [path];
    });
  }

  private tracked(): string[] {
    return this.repo.git("ls-files", "-z").split("\0").filter(Boolean);
  }

  private text(): string {
    const end = this.pick(["\n", "\r\n"]);
    const lines = Array.from({ length: this.below(4) }, () => `line ${(this.written += 1)}${end}`);
    return lines.join("") + this.pick(["", "no end", "mixed\r\nends\n"]);
  }

  private newPath(): string {
    const folder = this.pick(["", "src/", "src/deep er/", "build/", "docs/"]);
    return `${folder}${this.pick(["a", "b", "C", "data", "note é"])}${this.below(6)}${this.pick([".txt", ".ts", ".log", ".bin"])}`;
  }

  change(): void {
    const { repo } = this;
    const files = this.files();
    const path = this.pick(files);
    const kind = this.pick([
      "write",
      "write",
      "append",
      "sameSize",
      "sameSize",
      "delete",
      "rename",
      "renameCase",
      "fileToFolder",
      "ignore",
      "attributes",
      "infoAttributes",
      "autocrlf",
      "eol",
      "commit",
      "commitSome",
      "mode",
      "back",
      "assumeUnchanged",
      "nested",
    ]);
    this.log.push(`${kind} ${path}`);
    if (kind === "write") repo.write(this.newPath(), this.text());
    else if (kind === "append") repo.write(path, `${repo.read(path)}${this.text()}`);
    else if (kind === "sameSize") {
      const text = repo.readBytes(path).toString("latin1");
      repo.write(path, Buffer.from(text.replace(/[a-z]/, this.pick(["q", "w"])), "latin1"));
    } else if (kind === "delete" && path !== "README.md") repo.remove(path);
    else if (kind === "rename" || kind === "renameCase") {
      const to =
        kind === "rename" ? this.newPath() : join(dirname(path), basename(path).toUpperCase());
      mkdirSync(dirname(join(repo.dir, to)), { recursive: true });
      renameSync(join(repo.dir, path), join(repo.dir, to));
    } else if (kind === "fileToFolder" && !basename(path).startsWith(".")) {
      repo.remove(path);
      repo.write(`${path}/inside.txt`, this.text());
    } else if (kind === "ignore") {
      const rules = ["*.log", "build/", "src/a1.txt", "!build/b2.txt", "docs/*", "*.ts"];
      repo.write(this.pick([".gitignore", "src/.gitignore"]), `${this.pick(rules)}\n`);
    } else if (kind === "attributes" || kind === "infoAttributes") {
      const rules = ["* text=auto", "*.txt text", "*.txt -text", "*.ts eol=crlf", "*.bin binary"];
      const files = [".gitattributes", ".gitattributes", "src/.gitattributes"];
      const file = kind === "attributes" ? this.pick(files) : ".git/info/attributes";
      repo.write(file, `${this.pick(rules)}\n`);
    } else if (kind === "autocrlf") {
      repo.git("config", "core.autocrlf", this.pick(["true", "false", "input"]));
    } else if (kind === "eol") repo.git("config", "core.eol", this.pick(["lf", "crlf", "native"]));
    else if (kind === "commit") {
      repo.git("add", "-A", "--", ":/", ":(exclude,glob)**/inner/**");
      repo.git("commit", "--quiet", "--allow-empty", "-m", "all");
    } else if (kind === "commitSome") {
      repo.git("add", "--force", "--", path);
      repo.git("commit", "--quiet", "--allow-empty", "-m", "one, ignored or not");
    } else if (kind === "mode") {
      repo.git("add", "--force", "--", path);
      const mode = this.pick(["--chmod=+x", "--chmod=-x"]);
      // After a rename that only changed the case, git still knows the file by its earlier name.
      const known = this.tracked().find((file) => file.toLowerCase() === path.toLowerCase());
      if (known !== undefined) repo.git("update-index", mode, "--", known);
      repo.git("commit", "--quiet", "--allow-empty", "-m", "mode");
    } else if (kind === "back") {
      const commits = repo.git("rev-list", "HEAD").split("\n");
      repo.git("reset", "--quiet", this.pick(["--hard", "--soft", "--mixed"]), this.pick(commits));
    } else if (kind === "assumeUnchanged") {
      const tracked = this.tracked();
      const file = tracked.at(this.below(tracked.length || 1));
      if (file !== undefined) repo.git("update-index", "--assume-unchanged", "--", file);
    } else if (kind === "nested" && !repo.exists("inner")) createNestedRepo(repo, "inner");
  }
}

describe("the index kept between snapshots", () => {
  const SEQUENCES = 4;
  const STEPS = 6;

  it.each(Array.from({ length: SEQUENCES }, (_, index) => index + 1))(
    "gives the tree git finds when it reads every file (sequence %i)",
    async (seed) => {
      const repo = createRepo();
      for (const name of ["a1.txt", "b2.txt", "data3.bin"])
        repo.write(`src/${name}`, `${name}\r\n`);
      repo.commit("files");
      const editor = new Editor(repo, seed);
      const below = randomFrom(seed + 10_000);
      for (let step = 0; step < STEPS; step += 1) {
        for (let left = 1 + below(4); left > 0; left -= 1) editor.change();
        editor.log.push("snapshot");
        const racing = below(2) === 0;
        if (racing) {
          // Only a file that is as committed keeps its size and time in the index.
          repo.write(RACING, `racing ${step}\n`);
          repo.git("add", "--force", "--", RACING);
          repo.git("commit", "--quiet", "--allow-empty", "-m", "racing", "--", RACING);
          await snapshotTree(editedDuring(join(repo.dir, RACING)), repo.dir);
        }
        const kept = await snapshotTree(git, repo.dir);
        expect(kept, editor.log.join("; ")).toBe(await treeReadInFull(repo.dir));
      }
      expect(keptFiles(join(repo.dir, ".git"))).toHaveLength(1);
    },
  );

  it("sees an edit of the same size that was made while the last snapshot ran", async () => {
    const repo = createRepo();
    await snapshotTree(git, repo.dir);
    const during = await snapshotTree(editedDuring(join(repo.dir, "README.md")), repo.dir);
    expect(during).toBe(repo.git("rev-parse", "HEAD^{tree}"));

    const next = await snapshotTree(git, repo.dir);
    expect(repo.git("cat-file", "blob", `${next}:README.md`)).toBe("x readme");
  });

  it("reads no file again that has not changed", async () => {
    const { repo, readDuringSnapshot } = repoThatLogsReads();
    expect(await readDuringSnapshot()).toEqual(["one.txt", "three.txt", "two.txt"]);
    expect(await readDuringSnapshot()).toEqual([]);
    repo.write("two.txt", "TWO.txt\n");
    expect(await readDuringSnapshot()).toEqual(["two.txt"]);
  });

  it("reads only the edited files when the same ones change before every snapshot", async () => {
    const { repo, readDuringSnapshot } = repoThatLogsReads();
    await readDuringSnapshot();
    for (let edit = 1; edit <= 4; edit += 1) {
      repo.write("two.txt", `edit ${"x".repeat(edit)}\n`);
      repo.write("new.txt", `new ${"y".repeat(edit)}\n`);
      expect(await readDuringSnapshot(), `edit ${edit}`).toEqual(["new.txt", "two.txt"]);
    }
    expect(await snapshotTree(git, repo.dir)).toBe(await treeReadInFull(repo.dir));
  });

  it.each([
    ["an attribute file", (repo: TempRepo) => repo.write(".gitattributes", "*.txt text\n")],
    [
      "a filter setting",
      (repo: TempRepo) => repo.git("config", "filter.f.clean", "tr a-z A-Z | tr -d '\\r'"),
    ],
  ])("reads the files again when %s changes how git stores them", async (_, change) => {
    const repo = createRepo();
    repo.git("config", "filter.f.clean", "cat");
    repo.write(".gitattributes", "*.txt filter=f\n");
    repo.write("a.txt", "one\r\n");
    repo.commit("files");
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(repo.dir, "a.txt"), past, past);
    const before = await snapshotTree(git, repo.dir);

    change(repo);
    const after = await snapshotTree(git, repo.dir);
    expect(after).toBe(await treeReadInFull(repo.dir));
    const stored = (tree: string) => repo.git("rev-parse", `${tree}:a.txt`);
    expect(stored(after)).not.toBe(stored(before));
  });

  it("gives every one of several snapshots at once the right tree", async () => {
    const repo = createRepo();
    for (let index = 0; index < 40; index += 1) repo.write(`f${index}.txt`, `${index}\n`);
    repo.commit("files");
    for (let round = 0; round < 4; round += 1) {
      repo.write(`f${round}.txt`, `round ${round}\n`);
      repo.write(`new ${round}.txt`, "new\n");
      const trees = await Promise.all(Array.from({ length: 5 }, () => snapshotTree(git, repo.dir)));
      expect(new Set(trees)).toEqual(new Set([await treeReadInFull(repo.dir)]));
    }
    expect(keptFiles(join(repo.dir, ".git"))).toHaveLength(1);
  });

  it.each(["add", "write-tree"])(
    "gives the right tree although git may not store an object in %s, as when another git does so",
    async (command) => {
      const repo = createRepo();
      repo.write("new.txt", "new\n");
      const stderr = `error: unable to write file ${repo.dir}/.git/objects/06/d8: Permission denied`;
      let refusals = 2;
      const busy: ToolRunner = {
        ...git,
        run: async (args, options) => {
          if (args[0] !== command || refusals === 0) return git.run(args, options);
          refusals -= 1;
          throw new GitError(`git ${command} failed`, { stderr, exitCode: 128 });
        },
      };
      expect(await snapshotTree(busy, repo.dir)).toBe(await treeReadInFull(repo.dir));
      expect(refusals).toBe(0);
    },
  );

  it.each([
    ["empty", Buffer.alloc(0)],
    ["not an index", Buffer.from("garbage".repeat(100))],
    ["cut short", null],
  ])("reads every file when the kept index is %s", async (_, content) => {
    const repo = createRepo();
    repo.write("a.txt", "a\n");
    await snapshotTree(git, repo.dir);
    const [name = ""] = keptFiles(join(repo.dir, ".git"));
    const file = join(repo.dir, ".git", name);
    writeFileSync(file, content ?? readFileSync(file).subarray(0, 90));

    repo.write("a.txt", "b\n");
    expect(await snapshotTree(git, repo.dir)).toBe(await treeReadInFull(repo.dir));
    expect(await snapshotTree(git, repo.dir)).toBe(await treeReadInFull(repo.dir));
  });

  it("keeps one index per worktree, which goes with the worktree", async () => {
    const repo = createRepo();
    const other = join(createTempDir("chorus other "), "tree");
    repo.git("worktree", "add", "--quiet", "-b", "other", other);
    writeFileSync(join(other, "only here.txt"), "1\n");

    const trees = [await snapshotTree(git, repo.dir), await snapshotTree(git, other)];
    expect(trees).toEqual([await treeReadInFull(repo.dir), await treeReadInFull(other)]);
    expect(keptFiles(join(repo.dir, ".git"))).toHaveLength(1);
    expect(keptFiles(join(repo.dir, ".git", "worktrees", "tree"))).toHaveLength(1);

    repo.git("worktree", "remove", "--force", other);
    expect(readdirSync(join(repo.dir, ".git"))).not.toContain("worktrees");
  });

  it("clears away what a snapshot that never finished left behind", async () => {
    const repo = createRepo();
    const gitDir = join(repo.dir, ".git");
    const [old, young] = ["chorus-index-tmp-old", "chorus-index-tmp-young"];
    for (const name of [old, young]) writeFileSync(join(gitDir, name), "");
    const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(gitDir, old), hoursAgo, hoursAgo);

    await snapshotTree(git, repo.dir);
    expect(keptFiles(gitDir)).not.toContain(old);
    expect(keptFiles(gitDir)).toContain(young);
    rmSync(join(gitDir, young));
  });
});
