import { expect, it } from "vitest";

import { unifiedApprovalDiff } from "./codexPatch.js";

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
