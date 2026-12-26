import { describe, expect, it } from "vitest";

import type { Diff, DiffFile } from "../protocol/rpc.js";
import { buildTestChangeReviewPrompt, findWeakenedTests } from "./testWeakening.js";

function file(path: string, over: Partial<DiffFile> = {}): DiffFile {
  return {
    path,
    kind: "modify",
    additions: 1,
    deletions: 0,
    patch: "",
    binary: false,
    truncated: false,
    ...over,
  };
}

function patchOf(path: string, lines: string[]): string {
  return [`--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", ...lines, ""].join("\n");
}

const diffOf = (...files: DiffFile[]): Diff => ({ baseRef: "abc", files });

function added(path: string, ...lines: string[]): DiffFile {
  return file(path, {
    patch: patchOf(
      path,
      lines.map((line) => `+${line}`),
    ),
  });
}

describe("findWeakenedTests", () => {
  it.each([
    "tests/unit/alpha.test.ts",
    "src/alpha.spec.tsx",
    "pkg/alpha_test.go",
    "tests/test_alpha.py",
    "src/test/java/AlphaTest.java",
    "spec/alpha_spec.rb",
    "__tests__/alpha.js",
  ])("reports the deleted test file %s", (path) => {
    expect(findWeakenedTests(diffOf(file(path, { kind: "delete" })))).toEqual([
      `deleted the test file ${path}`,
    ]);
  });

  it.each(["src/alpha.ts", "tests/fixtures/data.json", "docs/testing.md", "src/latest.ts"])(
    "says nothing about deleting %s, which is not a test",
    (path) => {
      expect(findWeakenedTests(diffOf(file(path, { kind: "delete" })))).toEqual([]);
    },
  );

  it("reports a test file renamed to a name no runner collects", () => {
    const moved = file("src/alpha.old", { kind: "rename", oldPath: "src/alpha.test.ts" });
    expect(findWeakenedTests(diffOf(moved))).toEqual([
      "renamed the test file src/alpha.test.ts to src/alpha.old",
    ]);
  });

  it("says nothing about a test file that moves and stays a test file", () => {
    const moved = file("tests/b.test.ts", { kind: "rename", oldPath: "tests/a.test.ts" });
    expect(findWeakenedTests(diffOf(moved))).toEqual([]);
  });

  it.each([
    ["tests/alpha.test.ts", "tests/alpha.ts"],
    ["apps/server/tests/integration/x.test.ts", "apps/server/tests/integration/x.ts"],
    ["tests/test_math.py", "tests/math_checks.py"],
    ["src/test/java/AlphaTest.java", "src/test/java/Alpha.java"],
  ])("reports %s renamed out of the runner's pattern inside a test folder", (from, to) => {
    const moved = file(to, { kind: "rename", oldPath: from });
    expect(findWeakenedTests(diffOf(moved))).toEqual([`renamed the test file ${from} to ${to}`]);
  });

  it.each([
    ["__tests__/alpha.js", "__tests__/beta.js"],
    ["tests/helpers.ts", "tests/support.ts"],
    ["tests/alpha.ts", "tests/alpha.test.ts"],
    ["tests/test_math.py", "tests/math_test.py"],
  ])("says nothing about %s renamed to %s, which is collected as before", (from, to) => {
    expect(findWeakenedTests(diffOf(file(to, { kind: "rename", oldPath: from })))).toEqual([]);
  });

  it.each([
    ["a.test.ts", 'it.skip("x", () => {});'],
    ["a.test.ts", 'describe.only("x", () => {});'],
    ["a.test.ts", 'test.concurrent.skip("x", () => {});'],
    ["a.test.ts", 'it.todo("x");'],
    ["a.test.ts", 'xit("x", () => {});'],
    ["a.test.ts", 'it("x", { skip: true }, () => {});'],
    ["tests/test_a.py", "@pytest.mark.xfail"],
    ["tests/test_a.py", "@unittest.skip('later')"],
    ["tests/test_a.py", "        self.skipTest('flaky')"],
    ["src/lib.rs", "    #[ignore]"],
    ["a_test.go", '    t.Skip("later")'],
    ["src/test/java/ATest.java", "@Disabled"],
    ["tests/ATests.cs", '[Fact(Skip = "later")]'],
    ["spec/a_spec.rb", "  xit 'x' do"],
    ["a.test.ts", 'it.runIf(false)("x", () => {});'],
    ["a.test.ts", "  ctx.skip();"],
    ["a.test.ts", "    this.skip();"],
    ["a.test.ts", "  t.skip('later');"],
    ["a.test.ts", "  { skip: true },"],
    ["a.test.ts", '  { todo: "later" },'],
    ["a_test.go", "//go:build ignore"],
    ["a_test.go", "// +build ignore"],
    ["tests/test_a.py", "@skip('later')"],
    ["tests/test_a.py", "    @skipUnless(sys.platform == 'linux', 'posix')"],
    ["tests/test_a.py", "@expectedFailure"],
    ["tests/test_a.py", "        raise SkipTest('flaky')"],
  ])("reports the skip marker added to %s: %s", (path, line) => {
    const found = findWeakenedTests(diffOf(added(path, line)));
    expect(found).toEqual([`added a skip marker in ${path}: ${line.trim()}`]);
  });

  it.each([
    ["a.test.ts", "const rest = stream.skip(2);"],
    ["a.test.ts", "model.fit(data);"],
    ["src/query.ts", "it.only(value);"],
    ["a.test.ts", 'it("skips the header", () => {});'],
    ["a.test.ts", "expect(parse(args)).toEqual({ skip: true, force: false });"],
    ["a.test.ts", "    skip: true,"],
    ["a_test.go", "//go:build linux"],
    ["tests/test_a.py", "@skipper.register"],
  ])("leaves ordinary code in %s alone: %s", (path, line) => {
    expect(findWeakenedTests(diffOf(added(path, line)))).toEqual([]);
  });

  it("says nothing about a marker that only moved", () => {
    const moved = file("a.test.ts", {
      patch: patchOf("a.test.ts", ['-it.skip("x", run);', '+  it.skip("x", run);']),
    });
    expect(findWeakenedTests(diffOf(moved))).toEqual([]);
  });

  it("says when a test file's change is too large to read", () => {
    const large = file("a.test.ts", { truncated: true });
    expect(findWeakenedTests(diffOf(large))).toEqual([
      "changed a.test.ts by more than could be read",
    ]);
  });
});

describe("buildTestChangeReviewPrompt", () => {
  it("names the helper, what it did, and shows the change", () => {
    const prompt = buildTestChangeReviewPrompt({
      goal: "Ship alpha",
      helper: "fixer",
      findings: ["deleted the test file tests/a.test.ts"],
      diff: "-expect(1).toBe(1);",
    });
    expect(prompt).toContain("integration fixer");
    expect(prompt).toContain("deleted the test file tests/a.test.ts");
    expect(prompt).toContain("-expect(1).toBe(1);");
    expect(prompt).toContain("```chorus-verdict");
    expect(prompt).toContain("do not edit");
  });
});
