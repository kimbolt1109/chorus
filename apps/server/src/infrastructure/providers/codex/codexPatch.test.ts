import { expect, it } from "vitest";

import { patchChanges, unifiedApprovalDiff } from "./codexPatch.js";

it("builds a multi-file unified patch with literal add content and old and new paths", () => {
  expect(
    unifiedApprovalDiff([
      { path: "new.txt", kind: "add", diff: "hello\nAuthorization: Bearer synthetic-value" },
      {
        path: "old.txt",
        movePath: "moved.txt",
        kind: "rename",
        diff: "--- old.txt\n+++ moved.txt\n@@ -1 +1 @@\n-before\n+after\n",
      },
      { path: "gone.txt", kind: "delete", diff: "line\n" },
    ]),
  ).toBe(
    [
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+hello",
      "+Authorization: Bearer synthetic-value",
      "\\ No newline at end of file",
      "--- a/old.txt",
      "+++ b/moved.txt",
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "--- a/gone.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-line",
      "",
    ].join("\n"),
  );
});

it("uses the supplied deletion hunk and normalizes Windows path separators", () => {
  expect(
    unifiedApprovalDiff([
      { path: "folder\\gone.txt", kind: "delete", diff: "@@ -1 +0,0 @@\n-line\n" },
    ]),
  ).toBe("--- a/folder/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-line\n");
  expect(unifiedApprovalDiff([])).toBeUndefined();
});

it("represents empty file creation and deletion with mode headers", () => {
  expect(
    unifiedApprovalDiff([
      { path: "new.txt", kind: "add", diff: "" },
      { path: "gone.txt", kind: "delete", diff: "" },
    ]),
  ).toBe(
    "diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n" +
      "diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n",
  );
});

it("uses cwd-relative Windows headers and keeps outside paths absolute, including rename targets", () => {
  expect(
    unifiedApprovalDiff(
      [
        { path: "C:\\Project\\sub\\new.txt", kind: "add", diff: "" },
        {
          path: "c:\\project\\old.txt",
          movePath: "C:\\project-other\\moved.txt",
          kind: "rename",
          diff: "@@ -1 +1 @@\n-before\n+after\n",
        },
        { path: "D:\\project\\gone.txt", kind: "delete", diff: "line\n" },
      ],
      "C:\\project",
    ),
  ).toBe(
    [
      "diff --git a/sub/new.txt b/sub/new.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/sub/new.txt",
      "--- a/old.txt",
      "+++ b/C:/project-other/moved.txt",
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "--- a/D:/project/gone.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-line",
      "",
    ].join("\n"),
  );
});

it("resolves POSIX cwd paths by directory boundaries", () => {
  expect(
    unifiedApprovalDiff(
      [
        { path: "/project/root/../outside.txt", kind: "delete", diff: "line\n" },
        { path: "/project/root/.config", kind: "add", diff: "config\n" },
      ],
      "/project/root",
    ),
  ).toBe(
    "--- a//project/root/../outside.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-line\n" +
      "--- /dev/null\n+++ b/.config\n@@ -0,0 +1,1 @@\n+config\n",
  );
});

it("limits very large changes and still builds an approval diff from them", () => {
  const content = "a line of text\n".repeat(30_000);
  const update = `@@ -1,30000 +1,30000 @@\n${"-old\n".repeat(30_000)}${"+new\n".repeat(30_000)}`;
  const changes = patchChanges([
    { path: "new.txt", kind: { type: "add" }, diff: content },
    { path: "gone.txt", kind: { type: "delete" }, diff: content },
    { path: "same.txt", kind: { type: "update", move_path: null }, diff: update },
    { path: "small.txt", kind: { type: "add" }, diff: "hi\n" },
  ]);
  expect(changes?.map(({ diffTruncated }) => diffTruncated)).toEqual([true, true, true, undefined]);
  for (const change of changes ?? []) expect(change.diff?.length).toBeLessThanOrEqual(200_000);
  expect(changes?.[3]).toEqual({ path: "small.txt", kind: "add", diff: "hi\n" });

  const approval = unifiedApprovalDiff(changes ?? []) ?? "";
  expect(approval.match(/^(---|\+\+\+) .*$/gm)).toEqual([
    "--- /dev/null",
    "+++ b/new.txt",
    "--- a/gone.txt",
    "+++ /dev/null",
    "--- a/same.txt",
    "+++ b/same.txt",
    "--- /dev/null",
    "+++ b/small.txt",
  ]);
  expect(approval).toMatch(/^@@ -0,0 \+1,\d+ @@\n\+a line of text$/m);
  expect(approval).toMatch(/^@@ -1,\d+ \+0,0 @@\n-a line of text$/m);
  expect(approval).not.toMatch(/^[-+]@@/m);
  expect(approval.match(/ lines left out$/gm)).toHaveLength(4);
});
