import type { ClientFrame, Thread } from "@chorus/core";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { Composer } from "./Composer";

afterEach(cleanup);

type Request = Extract<ClientFrame, { t: "req" }>;

function idleThread(): Thread {
  const idle = createDemoData().shell.threads.find((thread) => thread.status === "idle");
  if (idle === undefined) throw new Error("demo data has no idle thread");
  return idle;
}

/** Mounts the composer over a fake socket whose shell snapshot has already arrived. */
function mount(thread: Thread = idleThread()) {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <Composer thread={thread} textareaRef={null} />
      </ToastProvider>
    </RpcProvider>,
  );
  // rpcFixture's socket does not auto-open. Opening it makes the client send its
  // subscriptions from the `open` event, so open first, then answer the sub frame.
  act(() => {
    fixture.socket().open();
    const sub = fixture.frame("sub").id;
    fixture.socket().receive({ t: "snap", sub, seq: 1, data: createDemoData().shell });
    fixture.socket().receive({ t: "sync", sub, seq: 1 });
  });
  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const succeed = () =>
    fixture.socket().receive({ t: "res", id: fixture.frame("req").id, ok: true, result: {} });
  return { ...fixture, requests, succeed };
}

async function type(message: string) {
  await userEvent.type(screen.getByLabelText("Message"), message);
}

describe("Composer", () => {
  it("sends on Enter and clears the box", async () => {
    const rig = mount();
    await type("fix the flaky test");

    await userEvent.keyboard("{Enter}");
    rig.succeed();

    expect(rig.requests("threads.send").at(-1)?.params).toEqual({
      threadId: idleThread().id,
      text: "fix the flaky test",
      attachments: [],
      delivery: "queue",
    });
    await waitFor(() => {
      expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
    });
  });

  it("keeps a new line on Shift+Enter without sending", async () => {
    const rig = mount();
    await type("line one");

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    expect(rig.requests("threads.send")).toHaveLength(0);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("line one\n");
  });

  it("restores the message and explains when the send fails", async () => {
    const rig = mount();
    await type("keep me");

    await userEvent.keyboard("{Enter}");
    rig.socket().receive({
      t: "err",
      id: rig.frame("req").id,
      error: { code: "internal", message: "provider offline" },
    });

    await waitFor(() => {
      expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("keep me");
    });
    expect(screen.getByText("Message not sent")).toBeTruthy();
    expect(screen.getByText("provider offline")).toBeTruthy();
  });

  it("does not send an empty message", async () => {
    const rig = mount();
    await type("   ");

    await userEvent.keyboard("{Enter}");

    expect(rig.requests("threads.send")).toHaveLength(0);
  });

  it("shows Stop while the thread is running and interrupts on Escape", async () => {
    const running = createDemoData().shell.threads.find((thread) => thread.status === "running");
    if (running === undefined) throw new Error("demo data has no running thread");
    const rig = mount(running);

    await type("stop please");
    await userEvent.keyboard("{Escape}");

    expect(rig.requests("threads.interrupt")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Stop the running turn" })).toBeTruthy();
  });

  it("cycles the permission mode with Shift+Tab", async () => {
    // The demo providers only offer "ask", so this test supplies a provider with several modes.
    const rig = mount();
    const sub = rig.frame("sub").id;
    const shell = createDemoData().shell;
    const thread = idleThread();
    const multi = shell.providers.map((entry) =>
      entry.profile.id === thread.profileId
        ? {
            ...entry,
            capabilities: { ...entry.capabilities, permissionModes: ["ask", "edits", "full"] },
          }
        : entry,
    );
    act(() => {
      rig.socket().receive({ t: "snap", sub, seq: 2, data: { ...shell, providers: multi } });
    });

    await userEvent.click(screen.getByLabelText("Message"));
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

    expect(screen.getByRole("button", { name: /Permission mode/ }).textContent).toContain("Edits");
  });
});
