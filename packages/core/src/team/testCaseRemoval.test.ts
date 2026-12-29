import { describe, expect, it } from "vitest";

import type { Diff, DiffFile } from "../protocol/rpc.js";
import { findWeakenedTests } from "./testWeakening.js";

/** A file whose one hunk is `lines`, each already carrying its sign. */
function changed(path: string, lines: string[], over: Partial<DiffFile> = {}): DiffFile {
  return {
    path,
    kind: "modify",
    additions: 1,
    deletions: 1,
    patch: [`--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", ...lines, ""].join("\n"),
    binary: false,
    truncated: false,
    ...over,
  };
}

const removed = (lines: string[]): string[] => lines.map((line) => `-${line}`);
const added = (lines: string[]): string[] => lines.map((line) => `+${line}`);

const found = (...files: DiffFile[]): string[] =>
  findWeakenedTests({ baseRef: "abc", files } satisfies Diff);

const JS_TEST = ['it("adds", () => {', "  expect(add(1, 1)).toBe(2);", "});"];

describe("a test case taken out of a file that stays", () => {
  it.each([
    ["a.test.ts", JS_TEST, "adds"],
    ["a.test.ts", ['  test("adds", async () => {', "  });"], "adds"],
    ["a.test.ts", ['test.each([1, 2])("doubles %d", (n) => {', "});"], "doubles %d"],
    ["a.test.ts", ["it.each`", "  a | b", '`("sums $a", () => {});'], "sums $a"],
    ["a.test.ts", ["it.each([", "  [1, 2],", '])("pairs %d", () => {', "});"], "pairs %d"],
    ["a.test.ts", ["it(", '  "a very long name",', "  () => {},", ");"], "a very long name"],
    ["a.test.js", ["xit('later', () => {});"], "later"],
    ["tests/test_a.py", ["def test_adds():", "    assert add(1, 1) == 2"], "test_adds"],
    ["tests/test_a.py", ["    async def test_waits(self):", "        pass"], "test_waits"],
    ["a_test.go", ["func TestAdds(t *testing.T) {", "}"], "TestAdds"],
    ["a_test.go", ["func BenchmarkAdds(b *testing.B) {", "}"], "BenchmarkAdds"],
    ["a_test.go", ["func FuzzAdds(f *testing.F) {", "}"], "FuzzAdds"],
    ["a_test.go", ["func (s *Suite) TestAdds() {", "}"], "TestAdds"],
    ["src/lib.rs", ["    #[test]", "    fn adds() {", "    }"], "adds"],
    ["src/lib.rs", ["#[tokio::test]", "async fn waits() {", "}"], "waits"],
    ["src/test/java/ATest.java", ["    @Test", "    void adds() {", "    }"], "adds"],
    [
      "src/test/java/ATest.java",
      ["@ParameterizedTest", "@ValueSource(ints = 1)", "void each(int n) {}"],
      "each",
    ],
    ["src/test/kotlin/ATest.kt", ["    @Test fun adds() {", "    }"], "adds"],
    ["src/test/kotlin/ATest.kt", ["    @Test", "    fun `adds two`() {", "    }"], "adds two"],
    ["tests/ATests.cs", ["    [Fact]", "    public void Adds()", "    {", "    }"], "Adds"],
    [
      "tests/ATests.cs",
      ["    [Theory]", "    [InlineData(1)]", "    public void Each(int n) {}"],
      "Each",
    ],
    ["tests/ATests.cs", ["    [Test]", "    public async Task Waits() {}"], "Waits"],
    ["tests/ATests.cs", ["    [TestMethod]", "    public void Runs() {}"], "Runs"],
    ["tests/ATests.cs", ["    [TestCase(1)]", "    public void Cases(int n) {}"], "Cases"],
    ["spec/a_spec.rb", ['  it "adds" do', "  end"], "adds"],
    ["spec/a_spec.rb", ["  it { is_expected.to be_valid }"], "it { is_expected.to be_valid }"],
    ["test/a_test.rb", ["  def test_adds", "  end"], "test_adds"],
    ["test/a_test.rb", ['  test "adds" do', "  end"], "adds"],
    ["tests/ATest.php", ["    public function testAdds(): void", "    {", "    }"], "testAdds"],
    ["tests/ATest.php", ["    #[Test]", "    public function adds(): void {}"], "adds"],
    ["tests/ATest.php", ["    /** @test */", "    public function adds() {}"], "adds"],
    ["tests/APest.php", ["it('adds', function () {", "});"], "adds"],
  ])("holds a removed test in %s: %j", (path, lines, name) => {
    expect(found(changed(path, removed(lines)))).toEqual([`removed 1 test from ${path}: ${name}`]);
  });

  it("counts every test a file loses", () => {
    const lines = removed([...JS_TEST, 'it("subtracts", () => {});']);
    expect(found(changed("a.test.ts", lines))).toEqual([
      "removed 2 tests from a.test.ts: adds, subtracts",
    ]);
  });

  it("holds a test that was commented out", () => {
    const lines = ['-it("adds", () => {});', '+// it("adds", () => {});'];
    expect(found(changed("a.test.ts", lines))).toEqual(["removed 1 test from a.test.ts: adds"]);
  });

  it("holds a test that only lost its annotation", () => {
    const lines = ["-    @Test", "     void adds() {", "     }"];
    expect(found(changed("src/test/java/ATest.java", lines))).toEqual([
      "removed 1 test from src/test/java/ATest.java: adds",
    ]);
  });

  it.each([
    ["a.test.ts", ['-it("adds", () => {', '+it("adds two numbers", () => {', " });"]],
    ["a.test.ts", ['-it("adds", () => {', '+it("adds", async () => {', " });"]],
    ["tests/test_a.py", ["-def test_adds():", "+def test_sums():", "     pass"]],
    ["src/lib.rs", [" #[test]", "-fn adds() {", "+fn sums() {", " }"]],
  ])("says nothing about a test renamed in %s", (path, lines) => {
    expect(found(changed(path, lines))).toEqual([]);
  });

  it.each([
    ["src/a.ts", ["test(value, 2);"]],
    ["a.test.ts", ["test.beforeEach(async () => {});"]],
    ["a.test.ts", ['  await test.step("opens", async () => {});']],
    ["a.test.ts", ["  const valid = /x/.test(value);"]],
    ["a_test.go", ["func TestMain(m *testing.M) {", "}"]],
    ["a_test.go", ["func Testing() {", "}"]],
    ["src/lib.rs", ["#[cfg(test)]", "mod tests {}"]],
  ])("does not take what was removed from %s for a test: %j", (path, lines) => {
    expect(found(changed(path, removed(lines)))).toEqual([]);
  });

  it("says nothing about a test moved unchanged into another test file", () => {
    const from = changed("a.test.ts", removed(JS_TEST));
    const to = changed(
      "b.test.ts",
      added(['describe("sums", () => {', ...JS_TEST.map((line) => `  ${line}`), "});"]),
    );
    expect(found(from, to)).toEqual([]);
  });

  it("holds a test whose body did not move with it", () => {
    const from = changed("a.test.ts", removed(JS_TEST));
    const to = changed("b.test.ts", added(['it("adds", () => {', "});"]));
    expect(found(from, to)).toEqual(["removed 1 test from a.test.ts: adds"]);
  });

  it("holds a test moved where no runner looks for it", () => {
    const from = changed("tests/a.test.ts", removed(JS_TEST));
    const to = changed("tests/helpers.ts", added(JS_TEST));
    expect(found(from, to)).toEqual(["removed 1 test from tests/a.test.ts: adds"]);
  });

  it("says nothing about a deleted test file whose tests all moved", () => {
    const from = changed("a.test.ts", removed(JS_TEST), { kind: "delete" });
    const to = changed("b.test.ts", added(JS_TEST), { kind: "add" });
    expect(found(from, to)).toEqual([]);
  });

  it("holds a deleted test file that took a test with it", () => {
    const from = changed("a.test.ts", removed([...JS_TEST, 'it("other", () => {});']), {
      kind: "delete",
    });
    const to = changed("b.test.ts", added(JS_TEST));
    expect(found(from, to)).toEqual(["deleted the test file a.test.ts"]);
  });
});

describe("a resolver's change to a conflicted test file", () => {
  const conflicted = (ours: string[], theirs: string[], kept: string[]): DiffFile =>
    changed("a.test.ts", [
      ...removed(["<<<<<<< HEAD", ...ours, "=======", ...theirs, ">>>>>>> task"]),
      ...added(kept),
    ]);

  it("says nothing when one version of a test both sides changed is kept", () => {
    const ours = ['it("works", () => expect(a).toBe(1));'];
    const theirs = ['it("works", () => expect(a).toBe(2));'];
    expect(found(conflicted(ours, theirs, theirs))).toEqual([]);
  });

  it("holds a side's test that was dropped", () => {
    const ours = ['it("one", () => {});'];
    const theirs = ['it("two", () => {});'];
    expect(found(conflicted(ours, theirs, ours))).toEqual(["removed 1 test from a.test.ts: two"]);
  });

  it("holds a skip that replaces the one dropped with the other side", () => {
    const ours = ['it.skip("flaky one", () => {});', 'it("one", () => {});'];
    const theirs = ['it.skip("flaky two", () => {});', 'it("two", () => {});'];
    const kept = [...ours, 'it.skip("two", () => {});'];
    expect(found(conflicted(ours, theirs, kept))).toContain(
      'added a skip marker in a.test.ts: it.skip("two", () => {});',
    );
  });
});

describe("a skip that moves to another test", () => {
  it.each([
    ["src/lib.rs", "#[ignore]", "#[test]", "fn old() {}", "fn failing() {}"],
    ["src/test/java/ATest.java", "@Disabled", "@Test", "void old() {}", "void failing() {}"],
    [
      "tests/test_a.py",
      "@pytest.mark.skip",
      "@other",
      "def test_old(): pass",
      "def test_failing(): pass",
    ],
  ])("is held in %s: %s", (path, marker, annotation, oldTest, failing) => {
    const lines = [
      ...removed([marker, annotation, oldTest]),
      ` ${annotation}`,
      ...added([marker]),
      ` ${failing}`,
    ];
    expect(found(changed(path, lines))).toContain(`added a skip marker in ${path}: ${marker}`);
  });

  it("is not reported when the test moved with its skip", () => {
    const test = ["@Disabled", "@Test", "void old() {}"];
    const lines = [...removed(test), " @Test", " void other() {}", ...added(test)];
    expect(found(changed("src/test/java/ATest.java", lines))).toEqual([]);
  });

  it("is not reported when a skipped test moved unchanged into another file", () => {
    const test = ['it.skip("later", () => {', "});"];
    const from = changed("a.test.ts", removed(test));
    const to = changed("b.test.ts", added(test));
    expect(found(from, to)).toEqual([]);
  });

  it("is held when its condition is widened", () => {
    const lines = ['-it.skipIf(isWindows)("x", () => {', '+it.skipIf(true)("x", () => {', " });"];
    expect(found(changed("a.test.ts", lines))).toContain(
      'added a skip marker in a.test.ts: it.skipIf(true)("x", () => {',
    );
  });
});
