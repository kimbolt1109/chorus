import { describeNoAnswer, type ClientFrame, type GitStatus } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { GitActionsBar } from "./GitActionsBar";

type Request = Extract<ClientFrame, { t: "req" }>;

afterEach(cleanup);

function mountBar() {
  const fixture = rpcFixture();
  const onMutated = vi.fn();
  render(
    <ToastProvider>
      <GitActionsBar
        projectId="p1"
        threadId={null}
        client={fixture.client}
        active
        refreshKey={0}
        onMutated={onMutated}
      />
    </ToastProvider>,
  );
  const requests = (method: string) =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const answer = (method: string, reply: object) =>
    act(async () => fixture.socket().receive({ id: requests(method).at(-1)!.id, ...reply }));
  const showStatus = (ahead: number, files: string[]) => {
    const status: GitStatus = {
      isRepo: true,
      branch: "main",
      upstream: "origin/main",
      ahead,
      behind: 0,
      files: files.map((path) => ({ path, status: "modified", staged: false })),
      canOpenPullRequest: true,
    };
    return answer("git.status", { t: "res", ok: true, result: status });
  };
  return { ...fixture, requests, answer, showStatus, onMutated, user: userEvent.setup() };
}

const timeout = {
  t: "err",
  error: { code: "timeout", message: describeNoAnswer(180_000) },
};

it("reads the status again when a commit gave no answer, instead of calling it failed", async () => {
  const rig = mountBar();
  act(() => rig.socket().open());
  await rig.showStatus(0, ["a.ts"]);
  await rig.user.click(screen.getByRole("button", { name: "Commit" }));
  await rig.user.type(screen.getByLabelText("Commit message"), "slow hook");
  await rig.user.click(screen.getByRole("button", { name: "Commit changes" }));
  await rig.answer("git.commit", timeout);

  expect(screen.queryByText("Commit failed")).toBeNull();
  expect(screen.getByText("No answer yet")).toBeTruthy();
  expect(screen.getAllByText(/Uriel may still be working on this/)).not.toHaveLength(0);
  expect(rig.onMutated).toHaveBeenCalledOnce();
  expect(rig.requests("git.status")).toHaveLength(2);
  await rig.showStatus(1, []);
  expect(screen.getByText("0 files")).toBeTruthy();
});

it("reads the status again when a push failed", async () => {
  const rig = mountBar();
  act(() => rig.socket().open());
  await rig.showStatus(1, []);
  await rig.user.click(screen.getByRole("button", { name: "Push" }));
  await rig.answer("git.push", { t: "err", error: { code: "provider", message: "rejected" } });

  expect(screen.getByText("Push failed")).toBeTruthy();
  expect(rig.requests("git.status")).toHaveLength(2);
});

it("reads the status again when a pull request could not be opened", async () => {
  const rig = mountBar();
  act(() => rig.socket().open());
  await rig.showStatus(0, []);
  await rig.user.click(screen.getByRole("button", { name: "Open PR" }));
  await rig.user.click(screen.getByRole("button", { name: "Create pull request" }));
  await rig.answer("git.openPullRequest", {
    t: "err",
    error: { code: "provider", message: "push the branch first" },
  });

  expect(screen.getByText("Could not open pull request")).toBeTruthy();
  expect(rig.requests("git.status")).toHaveLength(2);
});
