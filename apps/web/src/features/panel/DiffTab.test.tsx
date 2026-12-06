import type { ClientFrame, Diff, GitStatus } from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { DiffTab } from "./DiffTab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Request = Extract<ClientFrame, { t: "req" }>;

const SAMPLE_DIFF: Diff = {
  baseRef: "main",
  files: [
    {
      path: "src/added.ts",
      kind: "add",
      additions: 2,
      deletions: 0,
      patch: "@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;",
      binary: false,
      truncated: false,
    },
    {
      path: "src/changed.ts",
      kind: "modify",
      additions: 1,
      deletions: 1,
      patch: "@@ -1,2 +1,2 @@\n-const x = 1;\n+const x = 2;\n@@ -10,1 +10,2 @@\n keep\n+tail",
      binary: false,
      truncated: true,
    },
    {
      path: "src/removed.ts",
      kind: "delete",
      additions: 0,
      deletions: 1,
      patch: "@@ -1,1 +0,0 @@\n-gone",
      binary: false,
      truncated: false,
    },
    {
      path: "src/new-name.ts",
      oldPath: "src/old-name.ts",
      kind: "rename",
      additions: 0,
      deletions: 0,
      patch: "",
      binary: true,
      truncated: false,
    },
  ],
};

const SAMPLE_STATUS: GitStatus = {
  isRepo: true,
  branch: "feat/diff-ui",
  upstream: "origin/feat/diff-ui",
  ahead: 2,
  behind: 1,
  files: [{ path: "src/added.ts", status: "added", staged: false }],
  canOpenPullRequest: true,
};

function mountDiff(diff: Diff = SAMPLE_DIFF, status: GitStatus = SAMPLE_STATUS) {
  const fixture = rpcFixture();
  const onFileCount = vi.fn();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <DiffTab threadId="t1" projectId="p1" client={fixture.client} onFileCount={onFileCount} />
      </ToastProvider>
    </RpcProvider>,
  );

  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );

  act(() => {
    fixture.socket().open();
  });
  const diffReq = requests("git.diff").at(-1);
  const statusReq = requests("git.status").at(-1);
  act(() => {
    if (diffReq) fixture.socket().receive({ t: "res", id: diffReq.id, ok: true, result: diff });
    if (statusReq) {
      fixture.socket().receive({ t: "res", id: statusReq.id, ok: true, result: status });
    }
  });

  return { ...fixture, requests, onFileCount };
}

describe("DiffTab", () => {
  it("keeps toolbar controls visible even when the diff has no changed files", async () => {
    mountDiff({ baseRef: "main", files: [] });

    expect(await screen.findByText("No changes")).toBeTruthy();
    expect(screen.getByLabelText("Diff scope")).toBeTruthy();
    expect(screen.getByLabelText("Find in diff")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh diff" })).toBeTruthy();
  });

  it("maps add/modify/delete/rename badges, shows rename paths, binary/truncated notices, and toggles split view", async () => {
    const rig = mountDiff();
    const user = userEvent.setup();

    await waitFor(() => expect(rig.onFileCount).toHaveBeenCalledWith(4));
    expect(screen.getByLabelText("add").textContent).toBe("A");
    expect(screen.getByLabelText("modify").textContent).toBe("M");
    expect(screen.getByLabelText("delete").textContent).toBe("D");
    expect(screen.getByLabelText("rename").textContent).toBe("R");
    expect(screen.getByText("src/old-name.ts → src/new-name.ts")).toBeTruthy();

    // Select truncated modified file
    await user.click(screen.getByRole("button", { name: /src\/changed\.ts/ }));
    expect(screen.getByText(/Diff output was truncated/)).toBeTruthy();

    // Toggle Split diff layout
    await user.click(screen.getByRole("button", { name: "Split" }));
    expect(document.querySelector(".diff--split")).toBeTruthy();

    // Select binary renamed file
    await user.click(screen.getByRole("button", { name: /src\/old-name\.ts/ }));
    expect(screen.getByText(/Binary file/)).toBeTruthy();
  });

  it("navigates files with J/K and hunks with [ / ] when focused inside the diff panel", async () => {
    mountDiff();
    await screen.findByText("src/added.ts");
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const firstFile = screen.getByRole("button", { name: /src\/added\.ts/ });
    firstFile.focus();
    fireEvent.keyDown(firstFile, { key: "j" });
    expect(
      screen.getByRole("button", { name: /src\/changed\.ts/ }).getAttribute("aria-current"),
    ).toBe("true");

    fireEvent.keyDown(firstFile, { key: "]" });
    expect(scrollSpy).toHaveBeenCalled();

    fireEvent.keyDown(firstFile, { key: "k" });
    expect(
      screen.getByRole("button", { name: /src\/added\.ts/ }).getAttribute("aria-current"),
    ).toBe("true");
  });

  it("runs git.commit, git.push, and git.openPullRequest from the GitActionsBar", async () => {
    const rig = mountDiff();
    const user = userEvent.setup();

    expect(await screen.findByText("feat/diff-ui")).toBeTruthy();
    expect(screen.getByText("↑2 ↓1")).toBeTruthy();

    // Commit
    await user.click(screen.getByRole("button", { name: "Commit" }));
    await user.type(screen.getByLabelText("Commit message"), "feat: split diff");
    await user.click(screen.getByRole("button", { name: "Commit changes" }));
    const commitReq = rig.requests("git.commit").at(-1)!;
    expect(commitReq.params).toEqual({
      projectId: "p1",
      threadId: "t1",
      message: "feat: split diff",
    });
    act(() => {
      rig.socket().receive({
        t: "res",
        id: commitReq.id,
        ok: true,
        result: { commit: "abcdef123456", message: "feat: split diff" },
      });
    });
    expect(await screen.findByText("Committed abcdef1")).toBeTruthy();

    // Push
    await user.click(screen.getByRole("button", { name: "Push" }));
    const pushReq = rig.requests("git.push").at(-1)!;
    act(() => {
      rig.socket().receive({ t: "res", id: pushReq.id, ok: true, result: { ok: true } });
    });
    expect(await screen.findByText("Branch pushed")).toBeTruthy();

    // Open PR
    await user.click(screen.getByRole("button", { name: "Open PR" }));
    const dialog = screen.getByRole("dialog", { name: "Open pull request" });
    await user.type(within(dialog).getByLabelText("Title"), "Add split diff");
    await user.click(within(dialog).getByLabelText("Open as draft pull request"));
    await user.click(within(dialog).getByRole("button", { name: "Create pull request" }));

    const prReq = rig.requests("git.openPullRequest").at(-1)!;
    expect(prReq.params).toEqual({
      projectId: "p1",
      threadId: "t1",
      title: "Add split diff",
      draft: true,
    });
    act(() => {
      rig.socket().receive({
        t: "res",
        id: prReq.id,
        ok: true,
        result: { url: "https://github.com/org/repo/pull/7" },
      });
    });
    expect(await screen.findByText("Pull request opened")).toBeTruthy();
  });
});
