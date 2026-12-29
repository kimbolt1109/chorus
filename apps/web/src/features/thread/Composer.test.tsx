import {
  DEFAULT_PREFERENCES,
  type ClientFrame,
  type PermissionMode,
  type Preferences,
  type Thread,
} from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import type { PanelTab } from "@/features/panel/Panel";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { makeTimer } from "@/features/timers/timers.fixtures";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { Composer } from "./Composer";
import { addComposerReference } from "./composerDraftBus";
import { updateDraftFiles } from "./threadDrafts";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

type Request = Extract<ClientFrame, { t: "req" }>;

function idleThread(): Thread {
  const idle = createDemoData().shell.threads.find((thread) => thread.status === "idle");
  if (idle === undefined) throw new Error("demo data has no idle thread");
  return idle;
}

/** Mounts the composer over a fake socket whose shell snapshot has already arrived. */
function mount(
  thread: Thread = idleThread(),
  options?: {
    preferences?: Partial<Preferences>;
    onOpenPanel?: (tab?: PanelTab) => void;
    agentsAtWork?: boolean;
    /** What every provider supports, in place of the demo's own. */
    permissionModes?: PermissionMode[];
  },
) {
  const fixture = rpcFixture();
  const { shell } = createDemoData();
  for (const { capabilities } of shell.providers) {
    capabilities.permissionModes = options?.permissionModes ?? capabilities.permissionModes;
  }
  const preferences: Preferences = { ...DEFAULT_PREFERENCES, ...options?.preferences };
  const tree = (shown: Thread) => (
    <RpcProvider client={fixture.client}>
      <PreferencesContext
        value={{
          preferences,
          ready: true,
          error: null,
          reload: async () => undefined,
          updatePreferences: async () => preferences,
        }}
      >
        <ToastProvider>
          <Composer
            thread={shown}
            textareaRef={null}
            agentsAtWork={options?.agentsAtWork}
            onOpenPanel={options?.onOpenPanel}
          />
        </ToastProvider>
      </PreferencesContext>
    </RpcProvider>
  );
  const { rerender } = render(tree(thread));
  act(() => {
    fixture.socket().open();
    const sub = fixture.frame("sub").id;
    fixture.socket().receive({ t: "snap", sub, seq: 1, data: shell });
    fixture.socket().receive({ t: "sync", sub, seq: 1 });
  });
  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const respondLast = (result: unknown) => {
    act(() => {
      fixture.socket().receive({ t: "res", id: fixture.frame("req").id, ok: true, result });
    });
  };
  /** The same thread as the server sends it after a change. */
  const show = (changed: Thread) => rerender(tree(changed));
  return { ...fixture, requests, respondLast, show };
}

async function type(message: string) {
  await userEvent.type(screen.getByLabelText("Message"), message);
}

const message = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

describe("an unsent message", () => {
  const here = { ...idleThread(), id: "thread-here" };
  const elsewhere = { ...idleThread(), id: "thread-elsewhere" };

  it("is still there after a look at another thread, and only in its own thread", async () => {
    mount(here);
    await type("A long half-written message");
    cleanup();

    mount(elsewhere);
    expect(message().value).toBe("");
    cleanup();

    mount(here);
    expect(message().value).toBe("A long half-written message");
    expect(message().selectionStart).toBe("A long half-written message".length);
  });

  it("is gone for good once it is sent", async () => {
    const rig = mount(here);
    await type("send this");
    await userEvent.keyboard("{Enter}");
    rig.respondLast({ runId: "run-1" });
    cleanup();

    mount(here);
    expect(message().value).toBe("");
  });

  it("comes back when sending fails after the thread was left", async () => {
    const rig = mount(here);
    await type("keep me");
    await userEvent.keyboard("{Enter}");
    const send = rig.requests("threads.send").at(-1)!;
    cleanup();

    await act(async () => {
      rig.socket().receive({
        t: "err",
        id: send.id,
        error: { code: "internal", message: "provider offline" },
      });
    });

    mount(here);
    expect(message().value).toBe("keep me");
  });

  it("can be typed while the last one is on its way, and stays when that one arrives", async () => {
    const rig = mount(here);
    await type("first");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("next");
    expect(message().value).toBe("next");

    await act(async () => rig.respondLast({ runId: "run-1" }));
    await userEvent.keyboard(" one");
    expect(message().value).toBe("next one");
    expect(rig.requests("threads.send")).toHaveLength(1);
  });

  it("can be typed while a sent one waits for a mode change, and is no part of it", async () => {
    const rig = mount(here);
    await userEvent.click(message());
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}first{Enter}");
    await userEvent.keyboard("next");
    expect(rig.requests("threads.send")).toHaveLength(0);

    await act(async () => rig.respondLast({ ...here, mode: "edits" }));
    expect(rig.requests("threads.send").at(-1)?.params).toMatchObject({ text: "first" });
    expect(message().value).toBe("next");
  });

  it("goes behind the last one when that one could not be sent", async () => {
    const rig = mount(here);
    await type("first");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("next");
    await act(async () => {
      rig.socket().receive({
        t: "err",
        id: rig.frame("req").id,
        error: { code: "internal", message: "provider offline" },
      });
    });

    expect(message().value).toBe("first\n\nnext");
  });

  it("can be typed right after a click on Send", async () => {
    mount(here);
    await type("first");
    await userEvent.click(screen.getByRole("button", { name: "Send message" }));
    await userEvent.keyboard("next");

    expect(document.activeElement).toBe(message());
    expect(message().value).toBe("next");
  });

  it("keeps its files, also one that finished uploading while another thread was open", async () => {
    let finishUpload: ((response: Response) => void) | undefined;
    vi.spyOn(globalThis, "fetch").mockReturnValue(
      new Promise((resolve) => (finishUpload = resolve)),
    );
    const rig = mount(here);
    fireEvent.change(screen.getByLabelText("Upload attachment"), {
      target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
    });
    cleanup();
    mount(here);
    expect(screen.getByRole("button", { name: /Uploading/ })).toBeTruthy();
    cleanup();

    await act(async () => {
      finishUpload?.(
        new Response(
          JSON.stringify({
            id: "att-1",
            kind: "file",
            name: "notes.txt",
            mime: "text/plain",
            path: "/tmp/att-1",
            bytes: 5,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
    });

    const back = mount(here);
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Send message" }));
    back.respondLast({ runId: "run-1" });
    expect(back.requests("threads.send")).toHaveLength(1);
    expect(rig.requests("threads.send")).toHaveLength(0);
    cleanup();
    mount(here);
    expect(screen.queryByText("notes.txt")).toBeNull();
  });
});

describe("a message that comes back", () => {
  const thread = idleThread();
  const failLast = (rig: ReturnType<typeof mount>) =>
    act(async () => {
      const error = { code: "disconnected", message: "The connection dropped" };
      rig.socket().receive({ t: "err", id: rig.frame("req").id, error });
    });
  const lastId = (rig: ReturnType<typeof mount>) => {
    const { params } = rig.requests("threads.send").at(-1)!;
    return (params as { clientMessageId?: string }).clientMessageId;
  };

  it("is sent again as the same message, so that a server that has it does not run it twice", async () => {
    const rig = mount(thread);
    await type("deploy it{Enter}");
    const first = lastId(rig);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    await failLast(rig);
    cleanup();

    const again = mount(thread);
    await userEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(lastId(again)).toBe(first);
    await act(async () => again.respondLast({ runId: "run-1" }));

    await type("deploy it{Enter}");
    expect(lastId(again)).not.toBe(first);
  });

  it("is a new message once its text was changed, also when it was changed back", async () => {
    const rig = mount(thread);
    await type("deploy it{Enter}");
    const first = lastId(rig);
    await failLast(rig);
    await type(" x{Backspace}{Backspace}{Enter}");

    expect(rig.requests("threads.send").at(-1)?.params).toMatchObject({ text: "deploy it" });
    expect(lastId(rig)).not.toBe(first);
  });

  it("is a new message when a review comment was added to it", async () => {
    const rig = mount(thread);
    await type("deploy it{Enter}");
    const first = lastId(rig);
    await failLast(rig);
    act(() =>
      addComposerReference(thread.id, {
        kind: "file_comment",
        file: "src/pay.ts",
        line: 12,
        snippet: "",
        comment: "Rounds the wrong way",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(lastId(rig)).not.toBe(first);
    await act(async () => rig.respondLast({ runId: "run-1" }));
  });
});

describe("review comments", () => {
  const thread = idleThread();
  const comment = (line: number) => ({
    kind: "file_comment" as const,
    file: "src/pay.ts",
    line,
    snippet: "",
    comment: "Rounds the wrong way",
  });
  const chip = (line: number) => screen.queryByText(`src/pay.ts:${line}`);

  it("stay in the box when they were added while a message was on its way", async () => {
    const rig = mount(thread);
    act(() => addComposerReference(thread.id, comment(12)));
    await type("Fix this{Enter}");
    act(() => addComposerReference(thread.id, comment(40)));
    expect(rig.requests("threads.send").at(-1)?.params).toMatchObject({
      text: expect.stringContaining("src/pay.ts:12"),
    });
    await act(async () => rig.respondLast({ runId: "run-1" }));

    expect(chip(12)).toBeNull();
    expect(chip(40)).toBeTruthy();
    await type("And this{Enter}");
    expect(rig.requests("threads.send").at(-1)?.params).toMatchObject({
      text: expect.stringContaining("src/pay.ts:40"),
    });
    await act(async () => rig.respondLast({ runId: "run-2" }));
    expect(chip(40)).toBeNull();
  });

  const scheduled = (rig: ReturnType<typeof mount>) => {
    const { params } = rig.requests("timers.create").at(-1)!;
    return (params as { message: string }).message;
  };

  it("go along with Send later, and only those leave the box", async () => {
    const rig = mount(thread);
    act(() => addComposerReference(thread.id, comment(12)));
    await type("Fix the review comments");
    await userEvent.click(screen.getByRole("button", { name: "Send later" }));
    expect(screen.getByText('"Fix the review comments"')).toBeTruthy();
    expect(screen.getByText("Goes with 1 review comment.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    act(() => addComposerReference(thread.id, comment(40)));

    expect(scheduled(rig)).toBe(
      "> Review comment on `src/pay.ts:12`:\n>\n> Rounds the wrong way\n\nFix the review comments",
    );
    await act(async () => rig.respondLast(makeTimer({ id: "later" })));
    expect(message().value).toBe("");
    expect(chip(12)).toBeNull();
    expect(chip(40)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove reference src/pay.ts:40" }));
  });

  it("can be sent later without any words", async () => {
    const rig = mount(thread);
    act(() => addComposerReference(thread.id, comment(12)));
    await userEvent.click(screen.getByRole("button", { name: "Send later" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(scheduled(rig)).toContain("Rounds the wrong way");
    await act(async () => rig.respondLast(makeTimer({ id: "later" })));
    expect(chip(12)).toBeNull();
  });
});

it("says that attached files are not sent later, and keeps them", async () => {
  const attachment = {
    id: "att-later",
    kind: "file" as const,
    name: "notes.txt",
    mime: "text/plain",
    path: "/tmp/att-later",
    bytes: 5,
  };
  updateDraftFiles(idleThread().id, () => ({ attachments: [{ attachment }], uploading: 0 }));
  const rig = mount();
  await type("Read the notes");
  await userEvent.click(screen.getByRole("button", { name: "Send later" }));
  expect(
    screen.getByText("Attached files are not sent later. They stay in the message box."),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
  await act(async () => rig.respondLast(makeTimer({ id: "later" })));
  expect(screen.getByText("notes.txt")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
});

describe("the light switch", () => {
  const onClaude = { ...idleThread(), profileId: "claude", light: undefined };
  const lightSwitch = () => screen.queryByRole("button", { name: "Light thread" });

  it("turns light on for the next message and says what is left out", async () => {
    const rig = mount(onClaude);
    expect(lightSwitch()?.getAttribute("aria-pressed")).toBe("false");
    expect(lightSwitch()?.title).toContain("your own hooks, plugins, skills and MCP servers");
    await userEvent.click(lightSwitch()!);

    expect(lightSwitch()?.getAttribute("aria-pressed")).toBe("true");
    expect(rig.requests("threads.update").at(-1)?.params).toEqual({
      threadId: onClaude.id,
      patch: { light: true },
    });
    const notice = screen.getByText(
      /^Light from the next message, or once background work is done\./,
    );
    expect(notice.textContent).toContain("your own hooks, plugins, skills and MCP servers");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByText(/^Light from the next message/)).toBeNull();
  });

  it("turns it off again with /light", async () => {
    const rig = mount({ ...onClaude, light: true });
    await type("/light{Enter}");

    expect(rig.requests("threads.update").at(-1)?.params).toEqual({
      threadId: onClaude.id,
      patch: { light: false },
    });
    expect(screen.getByText(/^Back to your full setup from the next message/)).toBeTruthy();
    expect(message().value).toBe("");
  });

  it("takes the notice away with the message it was about", async () => {
    const rig = mount(onClaude);
    await userEvent.click(lightSwitch()!);
    rig.respondLast({ ...onClaude, light: true });
    await type("hi{Enter}");
    expect(screen.getByText(/^Light from the next message/)).toBeTruthy();
    await waitFor(() => expect(rig.requests("threads.send")).toHaveLength(1));
    rig.respondLast({ runId: "run-1" });
    await waitFor(() => expect(screen.queryByText(/^Light from the next message/)).toBeNull());
  });

  it("leaves a notice about something else in place", async () => {
    const rig = mount(onClaude);
    await type("/usage-limits{Enter}");
    const limits = document.querySelector(".composer__notice")?.textContent;
    expect(limits).toBeTruthy();
    await type("hi{Enter}");
    await waitFor(() => expect(rig.requests("threads.send")).toHaveLength(1));
    await act(async () => rig.respondLast({ runId: "run-1" }));
    expect(document.querySelector(".composer__notice")?.textContent).toBe(limits);
  });

  it("keeps the notice when the message was not sent", async () => {
    const rig = mount(onClaude);
    await userEvent.click(lightSwitch()!);
    rig.respondLast({ ...onClaude, light: true });
    await type("hi{Enter}");
    await waitFor(() => expect(rig.requests("threads.send")).toHaveLength(1));
    await act(async () => {
      rig.socket().receive({
        t: "err",
        id: rig.frame("req").id,
        error: { code: "internal", message: "provider offline" },
      });
    });
    expect(screen.getByText(/^Light from the next message/)).toBeTruthy();
  });

  it("follows a switch made on another device", async () => {
    const rig = mount(onClaude);
    rig.show({ ...onClaude, light: true });
    expect(lightSwitch()?.getAttribute("aria-pressed")).toBe("true");
    rig.show({ ...onClaude, light: false });
    expect(lightSwitch()?.getAttribute("aria-pressed")).toBe("false");
  });

  it("speaks of background work only with a provider that can have some", async () => {
    mount({ ...onClaude, profileId: "codex" });
    await userEvent.click(lightSwitch()!);
    expect(screen.getByText(/^Light from the next message\. Leaves out/)).toBeTruthy();
  });

  it("goes back when the server says no", async () => {
    const rig = mount(onClaude);
    await userEvent.click(lightSwitch()!);
    await act(async () => {
      rig.socket().receive({
        t: "err",
        id: rig.frame("req").id,
        error: { code: "internal", message: "provider offline" },
      });
    });

    expect(lightSwitch()?.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText(/^Light from the next message/)).toBeNull();
    expect(screen.getByText("Could not change the light setting")).toBeTruthy();
  });

  it("is missing where nothing would change: a provider without it, and a team's thread", async () => {
    mount({ ...onClaude, profileId: "agy" });
    expect(lightSwitch()).toBeNull();
    await type("/light");
    expect(screen.getByText("No matching commands")).toBeTruthy();
    cleanup();

    mount({ ...onClaude, team: { runId: "team-run-1", taskId: null, role: "conductor" } });
    expect(lightSwitch()).toBeNull();
  });
});

describe("Composer", () => {
  it("keeps reviewer permissions and model fixed in the composer", async () => {
    const rig = mount({
      ...idleThread(),
      mode: "plan",
      team: { runId: "team-run-1", taskId: "task-1", role: "reviewer" },
    });
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /Permission mode: Plan/ }).disabled,
    ).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Model:/ }).disabled).toBe(true);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(rig.requests("threads.update")).toHaveLength(0);
  });

  it("switches model from the searchable picker, sends threads.update, and returns to the message box", async () => {
    const thread = idleThread();
    const rig = mount(thread);
    await userEvent.click(screen.getByRole("button", { name: /^Model: / }));
    await userEvent.type(screen.getByRole("combobox", { name: "Search models" }), "gpt");
    await userEvent.keyboard("{Enter}");

    expect(rig.requests("threads.update").at(-1)?.params).toEqual({
      threadId: thread.id,
      patch: { profileId: "codex", model: { model: "gpt-6.2-sol", effort: "high" } },
    });
    expect(screen.queryByRole("combobox", { name: "Search models" })).toBeNull();
    expect(screen.getByRole("button", { name: "Model: gpt-6.2-sol (high)" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Message"));
  });

  it("asks for the message in the agent's name and words the picker and Send plainly", () => {
    const thread = idleThread();
    const provider = createDemoData().shell.providers.find(
      (entry) => entry.profile.id === thread.profileId,
    );
    mount(thread);

    expect(screen.getByLabelText("Message").getAttribute("placeholder")).toBe(
      `Message ${provider?.profile.label}`,
    );
    const picker = screen.getByRole("button", { name: /Permission mode/ });
    expect(picker.textContent).toBe("Ask before changes");
    expect(screen.getByRole("button", { name: "Send message" }).textContent).toBe("Send");
  });

  it("keeps its shortcuts in tooltips rather than in a hint row or on its buttons", () => {
    mount();
    expect(document.querySelector(".composer__hint")).toBeNull();
    expect(document.querySelector("kbd")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Send message" }).getAttribute("aria-keyshortcuts"),
    ).toBe("Enter");
    expect(screen.getByRole("button", { name: "Slash commands" }).getAttribute("title")).toBe(
      "Slash commands (/)",
    );
  });

  it("sends on Enter and clears the box", async () => {
    const rig = mount();
    await type("fix the flaky test");

    await userEvent.keyboard("{Enter}");
    rig.respondLast({ runId: "run-1" });

    expect(rig.requests("threads.send").at(-1)?.params).toEqual({
      threadId: idleThread().id,
      text: "fix the flaky test",
      attachments: [],
      delivery: "queue",
      clientMessageId: expect.any(String),
    });
    await waitFor(() => {
      expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
    });
  });

  it("offers Send later once the draft has text", async () => {
    mount();
    const later = screen.getByRole("button", { name: "Send later" }) as HTMLButtonElement;
    expect(later.disabled).toBe(true);

    await type("run the nightly checks");

    expect(later.disabled).toBe(false);
  });

  it("puts the focus back into the box once a message is scheduled", async () => {
    const rig = mount();
    await type("run the nightly checks");
    await userEvent.click(screen.getByRole("button", { name: "Send later" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(rig.requests("timers.create")).toHaveLength(1);
    await act(async () => rig.respondLast(makeTimer({ id: "later" })));

    expect(document.activeElement).toBe(message());
    await userEvent.keyboard("yes, and then");
    expect(message().value).toBe("yes, and then");
  });

  it("keeps what is typed while Send later waits for its answer", async () => {
    const rig = mount();
    await type("run the nightly checks");
    await userEvent.click(screen.getByRole("button", { name: "Send later" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    await userEvent.click(message());
    await userEvent.keyboard(" and one more thing");
    await act(async () => rig.respondLast(makeTimer({ id: "later" })));

    expect(message().value).toBe("and one more thing");
  });

  it.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Cancel", () => userEvent.click(screen.getByRole("button", { name: "Cancel" }))],
    ["the clock", () => userEvent.click(screen.getByRole("button", { name: "Send later" }))],
  ])("goes back to the box when Send later is closed with %s", async (_name, close) => {
    mount();
    await type("run the nightly checks");
    await userEvent.click(screen.getByRole("button", { name: "Send later" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Delay"));
    await close();
    expect(screen.queryByRole("dialog", { name: "Send later" })).toBeNull();
    expect(document.activeElement).toBe(message());
    expect(message().value).toBe("run the nightly checks");
  });

  it("keeps a new line on Shift+Enter without sending", async () => {
    const rig = mount();
    await type("line one");

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    expect(rig.requests("threads.send")).toHaveLength(0);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("line one\n");
  });

  it("respects preferences.sendKey = mod-enter", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const rig = mount(idleThread(), { preferences: { sendKey: "mod-enter" } });
    await type("multiline");
    await userEvent.keyboard("{Enter}");
    expect(rig.requests("threads.send")).toHaveLength(0);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("multiline\n");

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    rig.respondLast({ runId: "run-2" });
    expect(rig.requests("threads.send")).toHaveLength(1);
  });

  it("restores the message and explains when the send fails", async () => {
    const rig = mount();
    await type("keep me");

    await userEvent.keyboard("{Enter}");
    act(() => {
      rig.socket().receive({
        t: "err",
        id: rig.frame("req").id,
        error: { code: "internal", message: "provider offline" },
      });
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
    expect(screen.getByText("42k / 200k")).toBeTruthy();
  });

  it("shows Stop while an agent in the background waits for an answer, and still sends", async () => {
    const rig = mount({ ...idleThread(), status: "waiting" });

    await userEvent.click(screen.getByRole("button", { name: "Stop the waiting agent" }));
    expect(rig.requests("threads.interrupt")).toHaveLength(1);
    rig.respondLast({ ok: true });

    await type("what next{Escape}");
    expect(rig.requests("threads.interrupt")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Send message" })).toBeTruthy();
    expect(screen.queryByLabelText("Delivery mode")).toBeNull();
  });

  it("shows Stop for agents that go on after their turn, but not to a stray Escape", async () => {
    const rig = mount(idleThread(), { agentsAtWork: true });

    await type("what next{Escape}");
    expect(rig.requests("threads.interrupt")).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Stop the agents at work" }));
    expect(rig.requests("threads.interrupt")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Send message" })).toBeTruthy();
  });

  it("cycles the permission mode with Shift+Tab and awaits threads.update BEFORE threads.send (B2)", async () => {
    const thread = idleThread();
    const rig = mount(thread);

    await userEvent.click(screen.getByLabelText("Message"));
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

    expect(screen.getByRole("button", { name: /Permission mode/ }).textContent).toContain("Edits");
    const updateReq = rig.requests("threads.update").at(-1);
    expect(updateReq?.params).toEqual({ threadId: thread.id, patch: { mode: "edits" } });

    await type("run safely");
    await userEvent.keyboard("{Enter}");

    // Must NOT dispatch threads.send while threads.update is still pending!
    expect(rig.requests("threads.send")).toHaveLength(0);

    // Resolve threads.update -> now threads.send proceeds.
    act(() => {
      rig.socket().receive({
        t: "res",
        id: updateReq!.id,
        ok: true,
        result: { ...thread, mode: "edits" },
      });
    });

    await waitFor(() => {
      expect(rig.requests("threads.send")).toHaveLength(1);
    });
    const reqMethods = rig.frames
      .filter((frame): frame is Request => frame.t === "req")
      .map((req) => req.method);
    expect(reqMethods.indexOf("threads.update")).toBeLessThan(reqMethods.indexOf("threads.send"));
  });

  it("leads out of a mode the provider does not support when it has only one", async () => {
    const thread: Thread = { ...idleThread(), mode: "ask" };
    const rig = mount(thread, { permissionModes: ["full"] });
    const control = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Permission mode/ });
    expect(control().title).toBe(
      "This provider does not support this mode. Press Shift+Tab to change to Full access.",
    );

    await userEvent.click(message());
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

    expect(rig.requests("threads.update").at(-1)?.params).toEqual({
      threadId: thread.id,
      patch: { mode: "full" },
    });
    expect(control().textContent).toContain("Full access");
    expect(control().disabled).toBe(true);
    cleanup();

    const clicked = mount(thread, { permissionModes: ["full"] });
    await userEvent.click(control());
    expect(clicked.requests("threads.update")).toHaveLength(1);
  });

  it("rolls back permission mode and aborts send if threads.update fails", async () => {
    const thread = idleThread();
    const rig = mount(thread);

    await userEvent.click(screen.getByLabelText("Message"));
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    const updateReq = rig.requests("threads.update").at(-1)!;
    await type("should not send");
    await userEvent.keyboard("{Enter}");

    act(() => {
      rig.socket().receive({
        t: "err",
        id: updateReq.id,
        error: { code: "validation", message: "mode locked" },
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Permission mode/ }).textContent).toContain("Ask");
    });
    expect(rig.requests("threads.send")).toHaveLength(0);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("should not send");
  });

  it("opens @ mention popover, searches project files, and inserts selected file", async () => {
    const rig = mount();
    await type("check ");
    // The search starts once the typing rests, which a slow PC would do between two real keys.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const value of ["check @", "check @w", "check @ws"]) {
      fireEvent.change(message(), { target: { value } });
    }
    expect(rig.requests("files.search")).toHaveLength(0);
    act(() => vi.runOnlyPendingTimers());
    vi.useRealTimers();
    expect(rig.requests("files.search").map(({ params }) => params)).toEqual([
      expect.objectContaining({ query: "ws" }),
    ]);
    rig.respondLast([{ path: "apps/server/src/api/wsSession.ts", kind: "file" }]);

    const option = await screen.findByRole("option", { name: /wsSession\.ts/ });
    await userEvent.click(option);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(
      "check @apps/server/src/api/wsSession.ts ",
    );
  });

  it("executes slash commands from the / popover", async () => {
    const onOpenPanel = vi.fn();
    const rig = mount(idleThread(), { onOpenPanel });
    await type("/di");

    const diffOption = await screen.findByRole("option", { name: /\/diff/ });
    expect(diffOption).toBeTruthy();
    await userEvent.keyboard("{Enter}");

    expect(onOpenPanel).toHaveBeenCalledWith("diff");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
    expect(rig.requests("threads.send")).toHaveLength(0);
  });

  it("uploads attached files to /api/attachments and includes them in threads.send", async () => {
    sessionStorage.setItem("chorus.sessionToken", "tok-99");
    const attachment = {
      id: "att-1",
      kind: "file" as const,
      name: "notes.txt",
      mime: "text/plain",
      path: "/tmp/att-1",
      bytes: 12,
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(attachment), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const rig = mount();
    const fileInput = screen.getByLabelText("Upload attachment") as HTMLInputElement;
    const file = new File(["hello world!"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await screen.findByText("notes.txt");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/attachments",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ authorization: "Bearer tok-99" }),
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Send message" }));
    rig.respondLast({ runId: "run-att" });
    expect(rig.requests("threads.send").at(-1)?.params).toMatchObject({
      attachments: [attachment],
    });
  });
});
