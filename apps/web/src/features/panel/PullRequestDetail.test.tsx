import { describeNoAnswer, type ClientFrame, type PullRequestDetail as Detail } from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { PullRequestDetail } from "./PullRequestDetail";

type Request = Extract<ClientFrame, { t: "req" }>;

const OPEN: Detail = {
  number: 7,
  title: "Slow checks",
  state: "open",
  draft: false,
  url: "https://github.com/acme/widgets/pull/7",
  headRefName: "slow",
  baseRefName: "main",
  author: "dev",
  updatedAt: "2026-12-27T10:00:00Z",
  body: "",
  mergeable: null,
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  checks: [],
  comments: [],
  commits: [],
  files: [],
};

afterEach(cleanup);

async function mountDetail() {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <PullRequestDetail
          projectId="p1"
          threadId={null}
          client={fixture.client}
          number={7}
          onClose={vi.fn()}
        />
      </ToastProvider>
    </RpcProvider>,
  );
  const requests = (method: string) =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const answer = (method: string, reply: object) =>
    act(async () => fixture.socket().receive({ id: requests(method).at(-1)!.id, ...reply }));
  const show = (result: Detail) => answer("git.getPullRequest", { t: "res", ok: true, result });
  act(() => fixture.socket().open());
  await show(OPEN);
  return { requests, answer, show, user: userEvent.setup() };
}

const timeout = {
  t: "err",
  error: { code: "timeout", message: describeNoAnswer(240_000) },
};

it("reads the pull request again when a merge gave no answer", async () => {
  const { user, requests, answer, show } = await mountDetail();
  await user.click(screen.getByRole("button", { name: "Merge PR" }));
  const dialog = screen.getByRole("dialog", { name: "Merge #7?" });
  await user.click(within(dialog).getByRole("button", { name: "Merge pull request" }));
  await answer("git.mergePullRequest", timeout);

  expect(screen.queryByText("Could not merge")).toBeNull();
  expect(screen.getByText("No answer yet")).toBeTruthy();
  expect(requests("git.getPullRequest")).toHaveLength(2);
  await show({ ...OPEN, state: "merged" });
  expect(screen.getByText("merged")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("reads the pull request again when a comment gave no answer, and keeps its text", async () => {
  const { user, requests, answer, show } = await mountDetail();
  await user.type(screen.getByLabelText("Comment body"), "Looks good");
  await user.click(screen.getByRole("button", { name: "Add comment" }));
  await answer("git.commentPullRequest", timeout);

  expect(screen.queryByText("Could not post the comment")).toBeNull();
  expect(requests("git.getPullRequest")).toHaveLength(2);
  await show({
    ...OPEN,
    comments: [
      {
        id: "c1",
        author: "dev",
        body: "Posted after all",
        createdAt: "2026-12-27T10:05:00Z",
        path: null,
        line: null,
      },
    ],
  });
  expect(screen.getByText("Posted after all")).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Comment body").value).toBe("Looks good");
});
