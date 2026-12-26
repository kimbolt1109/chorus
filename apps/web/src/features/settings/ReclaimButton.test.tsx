import type { ClientFrame, ReclaimResult } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ReclaimButton } from "./ReclaimButton";

type Request = Extract<ClientFrame, { t: "req" }>;

const FOUND: ReclaimResult = {
  dryRun: true,
  prunedEvents: 12,
  prunedUsageRecords: 3,
  beforeBytes: 4 * 1024 * 1024,
  afterBytes: 4 * 1024 * 1024,
  reclaimedBytes: 1024 * 1024,
  oldCheckpoints: 1234,
};

afterEach(cleanup);

function mount() {
  const rig = rpcFixture();
  const onReclaimed = vi.fn();
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <ToastProvider>
        <ReclaimButton onReclaimed={onReclaimed} />
      </ToastProvider>
    </RpcProvider>,
  );
  const requests = () =>
    rig.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === "maintenance.reclaim",
    );
  const answer = (result: ReclaimResult) => {
    const request = requests().at(-1);
    if (request === undefined) throw new Error("No maintenance.reclaim request");
    act(() => rig.socket().receive({ t: "res", id: request.id, ok: true, result }));
  };
  return { requests, answer, onReclaimed, user: userEvent.setup() };
}

it("shows what would go before it deletes anything", async () => {
  const { requests, answer, onReclaimed, user } = mount();
  await user.click(screen.getByRole("button", { name: "Reclaim space" }));
  expect(requests().map(({ params }) => params)).toEqual([
    { dryRun: true, pruneEventsOlderThanDays: 30 },
  ]);
  answer(FOUND);
  expect(await screen.findByText(/1,234 checkpoints .* can be deleted/)).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Delete and reclaim" }));
  expect(requests().at(-1)?.params).toEqual({
    dryRun: false,
    pruneEventsOlderThanDays: 30,
    deleteOldCheckpoints: true,
  });
  answer({ ...FOUND, dryRun: false });
  expect(await screen.findByText("Space reclaimed")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onReclaimed).toHaveBeenCalledOnce();
});

it("deletes nothing when it is cancelled", async () => {
  const { requests, answer, onReclaimed, user } = mount();
  await user.click(screen.getByRole("button", { name: "Reclaim space" }));
  answer(FOUND);
  await user.click(await screen.findByRole("button", { name: /Cancel/ }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests()).toHaveLength(1);
  expect(onReclaimed).not.toHaveBeenCalled();
});
