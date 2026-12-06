import { describe, expect, it } from "vitest";

import { parseStatus } from "./statusParser.js";

const H = "0000000000000000000000000000000000000000";

function z(...records: string[]): string {
  return `${records.join("\0")}\0`;
}

describe("parseStatus", () => {
  it("reads branch, upstream and ahead/behind", () => {
    const parsed = parseStatus(
      z(
        `# branch.oid ${H}`,
        "# branch.head feature/x",
        "# branch.upstream origin/feature/x",
        "# branch.ab +3 -1",
      ),
    );
    expect(parsed).toEqual({
      branch: "feature/x",
      upstream: "origin/feature/x",
      ahead: 3,
      behind: 1,
      files: [],
    });
  });

  it("reports no branch when HEAD is detached", () => {
    expect(parseStatus(z(`# branch.oid ${H}`, "# branch.head (detached)")).branch).toBeNull();
  });

  it("has no upstream and zero counts when the branch tracks nothing", () => {
    const parsed = parseStatus(z("# branch.oid (initial)", "# branch.head main"));
    expect(parsed).toMatchObject({ branch: "main", upstream: null, ahead: 0, behind: 0 });
  });

  it("maps an unstaged modification", () => {
    const parsed = parseStatus(z(`1 .M N... 100644 100644 100644 ${H} ${H} src/a b.ts`));
    expect(parsed.files).toEqual([{ path: "src/a b.ts", status: "modified", staged: false }]);
  });

  it("maps a staged addition and a staged modification", () => {
    const parsed = parseStatus(
      z(
        `1 A. N... 000000 100644 100644 ${H} ${H} new.txt`,
        `1 M. N... 100644 100644 100644 ${H} ${H} old.txt`,
      ),
    );
    expect(parsed.files).toEqual([
      { path: "new.txt", status: "added", staged: true },
      { path: "old.txt", status: "modified", staged: true },
    ]);
  });

  it("keeps a staged addition added when it was edited afterwards", () => {
    const parsed = parseStatus(z(`1 AM N... 000000 100644 100644 ${H} ${H} new.txt`));
    expect(parsed.files).toEqual([{ path: "new.txt", status: "added", staged: true }]);
  });

  it("maps staged and unstaged deletions", () => {
    const parsed = parseStatus(
      z(
        `1 D. N... 100644 000000 000000 ${H} ${H} gone-staged.txt`,
        `1 .D N... 100644 100644 000000 ${H} ${H} gone.txt`,
      ),
    );
    expect(parsed.files).toEqual([
      { path: "gone-staged.txt", status: "deleted", staged: true },
      { path: "gone.txt", status: "deleted", staged: false },
    ]);
  });

  it("treats a type change as a modification", () => {
    const parsed = parseStatus(z(`1 .T N... 100644 100644 120000 ${H} ${H} link`));
    expect(parsed.files).toEqual([{ path: "link", status: "modified", staged: false }]);
  });

  it("maps a rename to its new path and skips the old-path record", () => {
    const parsed = parseStatus(
      z(
        `2 R. N... 100644 100644 100644 ${H} ${H} R100 new name.txt`,
        "old name.txt",
        `1 .M N... 100644 100644 100644 ${H} ${H} after.txt`,
      ),
    );
    expect(parsed.files).toEqual([
      { path: "new name.txt", status: "renamed", staged: true },
      { path: "after.txt", status: "modified", staged: false },
    ]);
  });

  it("maps untracked files", () => {
    expect(parseStatus(z("? notes/todo.md")).files).toEqual([
      { path: "notes/todo.md", status: "untracked", staged: false },
    ]);
  });

  it("maps unmerged entries as conflicted and never staged", () => {
    const parsed = parseStatus(z(`u UU N... 100644 100644 100644 100644 ${H} ${H} ${H} clash.txt`));
    expect(parsed.files).toEqual([{ path: "clash.txt", status: "conflicted", staged: false }]);
  });

  it("ignores ignored-file records and an empty output", () => {
    expect(parseStatus(z("! build/out.js")).files).toEqual([]);
    expect(parseStatus("").files).toEqual([]);
  });
});
