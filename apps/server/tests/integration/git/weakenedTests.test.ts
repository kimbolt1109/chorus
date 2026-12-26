import { findWeakenedTests } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRepo, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";
import type { TempRepo } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(() => {
  removeTempDirs();
});

const jsTest = (name: string): string =>
  `  it("${name}", () => {\n    const value = make("${name}");\n    expect(value).toBeDefined();\n  });\n`;

const jsSuite = (...names: string[]): string =>
  `describe("suite", () => {\n${names.map(jsTest).join("\n")}});\n`;

const javaSuite = (...names: string[]): string =>
  `class ATest {\n${names
    .map((name) => `  @Test\n  void ${name}() {\n    check();\n  }\n`)
    .join("\n")}}\n`;

/** Commits `before`, applies `change`, and reads the diff git itself makes of it. */
async function weakened(
  before: Record<string, string>,
  change: (repo: TempRepo) => void,
): Promise<string[]> {
  const repo = createRepo();
  for (const [path, content] of Object.entries(before)) repo.write(path, content);
  const from = repo.commit("tests");
  change(repo);
  const diff = await createWorkspaceForTests().diff(repo.dir, from, "worktree");
  return findWeakenedTests(diff);
}

describe("test cases in git's own patches", () => {
  it.each(["one", "two", "three"])("sees the %s of three tests removed", async (gone) => {
    const rest = ["one", "two", "three"].filter((name) => name !== gone);
    const found = await weakened({ "a.test.ts": jsSuite("one", "two", "three") }, (repo) =>
      repo.write("a.test.ts", jsSuite(...rest)),
    );
    expect(found).toEqual([`removed 1 test from a.test.ts: ${gone}`]);
  });

  it("sees one annotated method removed from among others", async () => {
    const found = await weakened({ "src/test/ATest.java": javaSuite("a", "b", "c") }, (repo) =>
      repo.write("src/test/ATest.java", javaSuite("a", "c")),
    );
    expect(found).toEqual(["removed 1 test from src/test/ATest.java: b"]);
  });

  it("says nothing about tests moved unchanged between files that both stay", async () => {
    const found = await weakened(
      { "a.test.ts": jsSuite("one", "two", "three"), "b.test.ts": jsSuite("other") },
      (repo) => {
        repo.write("a.test.ts", jsSuite("one", "three"));
        repo.write("b.test.ts", jsSuite("other", "two"));
      },
    );
    expect(found).toEqual([]);
  });

  it("says nothing about a file split in two", async () => {
    const names = ["one", "two", "three", "four"];
    const found = await weakened({ "a.test.ts": jsSuite(...names) }, (repo) => {
      repo.remove("a.test.ts");
      repo.write("b.test.ts", jsSuite("one", "two"));
      repo.write("c.test.ts", jsSuite("three", "four"));
    });
    expect(found).toEqual([]);
  });

  it("says nothing about a reordered and re-indented file", async () => {
    const found = await weakened({ "a.test.ts": jsSuite("one", "two", "three") }, (repo) =>
      repo.write("a.test.ts", jsSuite("three", "one", "two").replaceAll("\n  ", "\n    ")),
    );
    expect(found).toEqual([]);
  });

  it("reads patches with Windows line endings", async () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const found = await weakened({ "a.test.ts": crlf(jsSuite("one", "two")) }, (repo) =>
      repo.write("a.test.ts", crlf(jsSuite("one"))),
    );
    expect(found).toEqual(["removed 1 test from a.test.ts: two"]);
  });
});
