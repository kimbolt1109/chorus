import type { ClientFrame } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ThreadSnoozeDialog } from "./ThreadSnoozeDialog";
import { ThreadUndoProvider } from "./useThreadUndo";

type Request = Extract<ClientFrame, { t: "req" }>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  const thread = createDemoData().shell.threads[0];
  if (thread === undefined) throw new Error("No demo thread");
  const close = vi.fn();
  const fixture = rpcFixture();
  act(() => fixture.socket().open());
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <ThreadUndoProvider>
          <ThreadSnoozeDialog thread={thread} close={close} />
        </ThreadUndoProvider>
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
  return { ...fixture, thread, close, requests, last };
}

it("snoozes for an hour and offers an Undo", async () => {
  const rig = mount();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "1 hour" }));
  const request = rig.last("threads.update");
  expect(request.params).toMatchObject({
    threadId: rig.thread.id,
    patch: { lifecycle: "snoozed" },
  });
  const until = (request.params as { patch: { snoozedUntil: string } }).patch.snoozedUntil;
  expect(Date.parse(until)).toBeGreaterThan(Date.now());

  act(() =>
    rig.socket().receive({
      t: "res",
      id: request.id,
      ok: true,
      result: { ...rig.thread, lifecycle: "snoozed", snoozedUntil: until },
    }),
  );

  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  expect(rig.close).toHaveBeenCalledTimes(1);
});

it("keeps an indefinite snooze without a wake time", async () => {
  const rig = mount();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "Indefinite" }));
  expect(rig.last("threads.update").params).toMatchObject({
    threadId: rig.thread.id,
    patch: { lifecycle: "snoozed", snoozedUntil: null },
  });
});

it("uses the custom wake time only when one is picked", async () => {
  const rig = mount();
  const user = userEvent.setup();

  expect(screen.getByRole("button", { name: "Snooze until" }).hasAttribute("disabled")).toBe(true);
  await user.type(screen.getByLabelText("Wake at"), "2026-12-09T10:30");
  await user.click(screen.getByRole("button", { name: "Snooze until" }));

  const patch = (rig.last("threads.update").params as { patch: { snoozedUntil: string } }).patch;
  expect(new Date(patch.snoozedUntil).getHours()).toBe(10);
  expect(new Date(patch.snoozedUntil).getMinutes()).toBe(30);
});
