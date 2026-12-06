import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createToolRunners } from "@/infrastructure/git-core/gitTools.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { restoreCheckpoint } from "@/infrastructure/git-snapshots/gitRestore.js";

import {
  createNestedRepo,
  createRepo,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 120_000 });

const git = createWorkspaceForTests();
const IGNORED_FILES = 5_000;

afterEach(removeTempDirs);

/** The real git runner that notes the most paths any call read from stdin or printed to stdout. */
function measuringGit(): { runner: ToolRunner; mostPathsInOneCall: () => number } {
  const { git: real } = createToolRunners({ env: hermeticEnv(), gitPath: gitPathForTests() });
  let most = 0;
  const countPaths = (text: string): number => text.split("\0").filter((p) => p !== "").length;
  const runner: ToolRunner = {
    tool: real.tool,
    resolve: () => real.resolve(),
    async run(args, options) {
      const result = await real.run(args, options);
      most = Math.max(most, countPaths(result.stdout), countPaths(options.input ?? ""));
      return result;
    },
  };
  return { runner, mostPathsInOneCall: () => most };
}

describe("restoreCheckpoint after a .gitignore edit with a large ignored folder", () => {
  it("lists the ignored folder as one entry instead of every file in it", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "node_modules/\n");
    repo.write("kept.txt", "kept v1\n");
    repo.commit("project");
    for (let index = 0; index < IGNORED_FILES; index += 1) {
      repo.write(`node_modules/pkg${index % 50}/file${index}.js`, `module ${index}\n`);
    }
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "node_modules/\n*.tmp\n");
    repo.write("src/created.ts", "new\n");
    repo.write("kept.txt", "edited by agent\n");
    const { runner, mostPathsInOneCall } = measuringGit();
    await restoreCheckpoint(runner, repo.dir, "run-1");

    expect(mostPathsInOneCall()).toBeLessThan(50);
    expect(repo.exists("src")).toBe(false);
    expect(repo.read("kept.txt")).toBe("kept v1\n");
    expect(repo.read(".gitignore")).toBe("node_modules/\n");
    expect(repo.read("node_modules/pkg0/file0.js")).toBe("module 0\n");
    expect(repo.read(`node_modules/pkg49/file${IGNORED_FILES - 1}.js`)).toBe(
      `module ${IGNORED_FILES - 1}\n`,
    );
  });

  it("removes a folder the run created but keeps the ignored folder inside it", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "node_modules/\n");
    repo.commit("project");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "# cleared\n");
    repo.write("packages/app/src/index.ts", "new\n");
    repo.write("packages/app/package.json", "{}\n");
    repo.write("packages/app/node_modules/dep/index.js", "dep\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("packages/app/src")).toBe(false);
    expect(repo.exists("packages/app/package.json")).toBe(false);
    expect(repo.read("packages/app/node_modules/dep/index.js")).toBe("dep\n");
    expect(repo.read(".gitignore")).toBe("node_modules/\n");
  });

  it("removes the files of a created folder around a repository inside it", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "*.log\n");
    repo.commit("project");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "# cleared\n");
    repo.write("tools/script.sh", "run\n");
    const vendored = createNestedRepo(repo, "tools/vendor/lib");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("tools/script.sh")).toBe(false);
    expect(vendored.read("inner.txt")).toBe("inner\n");
    expect(repo.exists(join("tools", "vendor", "lib", ".git"))).toBe(true);
  });

  it("expands a folder matched by dir/* so negated files inside it are still removed", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "out/*\n!out/keep.txt\n");
    repo.commit("project");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "# cleared\n");
    repo.write("out/keep.txt", "created by agent\n");
    repo.write("out/drop.txt", "ignored by checkpoint\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("out/keep.txt")).toBe(false);
    expect(repo.read("out/drop.txt")).toBe("ignored by checkpoint\n");
    expect(repo.read(".gitignore")).toBe("out/*\n!out/keep.txt\n");
  });
});
