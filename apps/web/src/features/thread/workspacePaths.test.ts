import { describe, expect, it } from "vitest";

import { relativeToRoot, threadWorkspaceRoot } from "./workspacePaths";

describe("threadWorkspaceRoot", () => {
  it("prefers the thread's worktree, then its scratch folder, then the project", () => {
    const base = { worktree: null, scratch: false, scratchDir: null };
    expect(
      threadWorkspaceRoot(
        { ...base, worktree: { path: "C:\\wt\\a", branch: "b", baseRef: "main" } },
        "C:\\repo",
      ),
    ).toBe("C:\\wt\\a");
    expect(
      threadWorkspaceRoot({ ...base, scratch: true, scratchDir: "C:\\data\\scratch\\t1" }, null),
    ).toBe("C:\\data\\scratch\\t1");
    expect(threadWorkspaceRoot(base, "/home/me/repo")).toBe("/home/me/repo");
    expect(threadWorkspaceRoot(base, null)).toBeNull();
  });
});

describe("relativeToRoot", () => {
  it("returns null for the workspace root itself, whatever the case or trailing slash", () => {
    expect(relativeToRoot("C:\\Repo\\Ledger", "c:\\repo\\ledger\\")).toBeNull();
    expect(relativeToRoot("/srv/app/", "/srv/app")).toBeNull();
  });

  it("shows a folder inside the workspace relative to it, in the path's own separators", () => {
    expect(relativeToRoot("C:\\repo\\apps\\web", "C:\\repo")).toBe("apps\\web");
    expect(relativeToRoot("/srv/app/packages/core", "/srv/app")).toBe("packages/core");
  });

  it("keeps paths outside the workspace absolute", () => {
    expect(relativeToRoot("C:\\repository-two", "C:\\repo")).toBe("C:\\repository-two");
    expect(relativeToRoot("/srv/App/x", "/srv/app")).toBe("/srv/App/x");
    expect(relativeToRoot("/tmp/build", null)).toBe("/tmp/build");
  });
});
