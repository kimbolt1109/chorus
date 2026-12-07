import type { ClientFrame } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { WorktreeHealthNotice } from "./WorktreeHealthNotice";

type Request = Extract<ClientFrame, { t: "req" }>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  const fixture = rpcFixture();
  act(() => fixture.socket().open());
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <WorktreeHealthNotice threadId="thread-1" worktreeKey="C:/work/chorus/wt:chorus/wt" />
      </ToastProvider>
    </RpcProvider>,
  );
  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const last = (method: string): Request => {
    const request = requests(method).at(-1);
    if (request === undefined) throw new Error("No " + method + " request");
    return request;
  };
  return { ...fixture, requests, last };
}

it("warns about a missing worktree and recreates it on request", async () => {
  const rig = mount();
  const user = userEvent.setup();
  const thread = createDemoData().shell.threads[0];
  if (thread === undefined) throw new Error("No demo thread");

  const health = rig.last("threads.worktreeHealth");
  expect(health.params).toEqual({ threadId: "thread-1" });
  act(() =>
    rig.socket().receive({
      t: "res",
      id: health.id,
      ok: true,
      result: { status: "missing_dir", path: "C:/work/chorus/wt", branch: "chorus/wt" },
    }),
  );

  expect(await screen.findByText(/worktree folder is missing/)).toBeTruthy();
  expect(screen.getByText("C:/work/chorus/wt")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Recreate worktree" }));
  const recover = rig.last("threads.recoverWorktree");
  expect(recover.params).toEqual({ threadId: "thread-1", strategy: "recreate" });
  act(() => rig.socket().receive({ t: "res", id: recover.id, ok: true, result: thread }));

  expect(await screen.findByText("Worktree recreated", { selector: ".toast__title" })).toBeTruthy();
});

it("switches the thread to the project checkout", async () => {
  const rig = mount();
  const user = userEvent.setup();
  const thread = createDemoData().shell.threads[0];
  if (thread === undefined) throw new Error("No demo thread");

  const health = rig.last("threads.worktreeHealth");
  act(() =>
    rig.socket().receive({
      t: "res",
      id: health.id,
      ok: true,
      result: { status: "missing_branch", path: null, branch: null },
    }),
  );

  expect(await screen.findByText(/worktree branch is gone/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Switch to project checkout" }));
  expect(rig.last("threads.recoverWorktree").params).toEqual({
    threadId: "thread-1",
    strategy: "detach_to_project",
  });
});

it("shows nothing while the worktree is healthy", async () => {
  const rig = mount();
  const health = rig.last("threads.worktreeHealth");
  act(() =>
    rig.socket().receive({
      t: "res",
      id: health.id,
      ok: true,
      result: { status: "ok", path: "C:/work/chorus/wt", branch: "chorus/wt" },
    }),
  );

  expect(screen.queryByRole("alert")).toBeNull();
});
