import type { ClientFrame, RpcResult } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ThreadDeleteDialog } from "./ThreadDeleteDialog";

afterEach(cleanup);

async function deleteThread(result: RpcResult<"threads.delete">): Promise<void> {
  const thread = createDemoData().shell.threads[0];
  if (thread === undefined) throw new Error("No demo thread");
  const rig = rpcFixture();
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <ToastProvider>
        <ThreadDeleteDialog thread={thread} close={vi.fn()} />
      </ToastProvider>
    </RpcProvider>,
  );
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
