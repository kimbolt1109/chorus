import type { ClientFrame, RpcResult, Thread } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ThreadDeleteDialog } from "./ThreadDeleteDialog";

afterEach(cleanup);

const WORKTREE = { path: "D:\\data\\worktrees\\t-1", branch: "chorus/thread/fix", baseRef: "main" };

function openDialog(change: Partial<Thread> = {}): ReturnType<typeof rpcFixture> {
  const demo = createDemoData().shell.threads[0];
  if (demo === undefined) throw new Error("No demo thread");
  const thread = { ...demo, worktree: null, team: null, ...change };
  const rig = rpcFixture();
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <ToastProvider>
        <ThreadDeleteDialog thread={thread} close={vi.fn()} />
      </ToastProvider>
    </RpcProvider>,
  );
  return rig;
}

async function deleteThread(result: RpcResult<"threads.delete">): Promise<void> {
  const rig = openDialog();
  await userEvent.click(screen.getByRole("button", { name: "Delete thread" }));
  const request = rig.frames.find(
    (frame): frame is Extract<ClientFrame, { t: "req" }> =>
      frame.t === "req" && frame.method === "threads.delete",
  );
  if (request === undefined) throw new Error("No threads.delete request");
  act(() => rig.socket().receive({ t: "res", id: request.id, ok: true, result }));
}

it("says that the thread is deleted", async () => {
  await deleteThread({ ok: true });
  expect(await screen.findAllByText("Thread deleted")).not.toHaveLength(0);
});

it("names a worktree that was kept, and why", async () => {
  const keptWorktree = {
    path: "D:\\data\\worktrees\\fix-login",
    reason: "It has changes that are not committed.",
  };
  await deleteThread({ ok: true, keptWorktree });
  expect(await screen.findAllByText("Thread deleted, but its worktree was kept")).not.toHaveLength(
    0,
  );
  expect(
    screen.getByText("It has changes that are not committed. D:\\data\\worktrees\\fix-login"),
  ).toBeTruthy();
});

it("warns that the worktree and the ignored files in it are deleted too", () => {
  openDialog({ worktree: WORKTREE });
  const warning = screen.getByText(/Its worktree is deleted too/);
  expect(warning.textContent).toContain("ignored files in it, such as .env");
  expect(warning.textContent).toContain('The branch "chorus/thread/fix" stays.');
  expect(warning.textContent).toContain(WORKTREE.path);
});

it.each([
  ["has no worktree", {}],
  [
    "works in the worktree of a team run, which stays",
    { worktree: WORKTREE, team: { runId: "r", taskId: "t", role: "worker" } },
  ],
] satisfies [string, Partial<Thread>][])("names no worktree when the thread %s", (_, change) => {
  openDialog(change);
  expect(screen.getByRole("dialog").textContent).toContain("and its transcript?");
  expect(screen.queryByText(/worktree/)).toBeNull();
});
