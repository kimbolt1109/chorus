import {
  DEFAULT_PREFERENCES,
  type ClientFrame,
  type Preferences,
  type RequestState,
  type ThreadSnapshot,
} from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { demoThreadSnapshot } from "@/features/demo/demoThread";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ThreadView } from "./ThreadView";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Request = Extract<ClientFrame, { t: "req" }>;

function mountThread(
  customize?: (snapshot: ThreadSnapshot) => ThreadSnapshot,
  onOpenPanel = vi.fn(),
  preferenceOverrides?: Partial<Preferences>,
) {
  const fixture = rpcFixture();
  const { shell } = createDemoData();
  const baseThread = shell.threads.find((entry) => entry.id === "backpressure")!;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const baseSnapshot = demoThreadSnapshot(baseThread, at);
  const snapshot = customize ? customize(baseSnapshot) : baseSnapshot;

  const tree = (overrides: Partial<Preferences> | undefined) => {
    const view = (
      <RpcProvider client={fixture.client}>
        <ToastProvider>
          <ThreadView threadId={snapshot.thread.id} onOpenPanel={onOpenPanel} />
        </ToastProvider>
      </RpcProvider>
    );
    if (overrides === undefined) return view;
    return (
      <PreferencesContext
        value={{
          preferences: { ...DEFAULT_PREFERENCES, ...overrides },
          ready: true,
          error: null,
          reload: async () => undefined,
          updatePreferences: async () => DEFAULT_PREFERENCES,
        }}
      >
        {view}
      </PreferencesContext>
    );
  };
  const view = render(tree(preferenceOverrides));
  const setPreferences = (overrides: Partial<Preferences>) => view.rerender(tree(overrides));

  act(() => {
    fixture.socket().open();
    const shellSub = fixture.frames.find(
      (frame) => frame.t === "sub" && frame.topic.kind === "shell",
    );
    const threadSub = fixture.frames.find(
      (frame) => frame.t === "sub" && frame.topic.kind === "thread",
    );
    if (shellSub?.t === "sub") {
      fixture.socket().receive({ t: "snap", sub: shellSub.id, seq: 1, data: shell });
      fixture.socket().receive({ t: "sync", sub: shellSub.id, seq: 1 });
    }
    if (threadSub?.t === "sub") {
      fixture.socket().receive({ t: "snap", sub: threadSub.id, seq: 1, data: snapshot });
      fixture.socket().receive({ t: "sync", sub: threadSub.id, seq: 1 });
    }
  });

  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );

  return { ...fixture, snapshot, onOpenPanel, requests, setPreferences };
}

/** The same request as an open approval that all three keys can answer. */
function asOpenApproval(state: RequestState): RequestState {
  return {
    ...state,
    status: "open",
    decision: null,
    resolvedAt: null,
    request: {
      kind: "approval",
      id: state.request.id,
      subject: "command",
      title: "Run tests",
      detail: "pnpm test",
      openedAt: state.request.openedAt,
      options: [
        { id: "yes", label: "Allow once", kind: "allow_once" },
        { id: "always", label: "Always allow", kind: "allow_always" },
        { id: "no", label: "Deny", kind: "reject_once" },
      ],
    },
  };
}

describe("ThreadView", () => {
  it("offers to remember what the owner wrote, on a device that may write", async () => {
    const rig = mountThread((snapshot) => ({
      ...snapshot,
      runs: snapshot.runs.map((run, index) => ({ ...run, fromOwner: index === 0 })),
    }));
    expect(rig.snapshot.thread.projectId).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Remember this" })).toBeNull();
    const [asked] = rig.requests("devices.access");
    act(() =>
      rig
        .socket()
        .receive({ t: "res", id: asked!.id, ok: true, result: { filesystemWrite: true } }),
    );
    expect(await screen.findAllByRole("button", { name: "Remember this" })).toHaveLength(1);
  });

  it("renders role=log transcript, live command output stream, inline resolved requests, and unsubscribes on unmount", async () => {
    const rig = mountThread();

    expect(screen.getByRole("log", { name: "Conversation transcript" })).toBeTruthy();
    // Resolved request from demoThread renders inline audit verdict.
    expect(screen.getByText("Allowed")).toBeTruthy();

    // Live output subscription for running command c2
    const outSub = rig.frames.find(
      (frame) => frame.t === "sub" && frame.topic.kind === "output" && frame.topic.itemId === "c2",
    );
    expect(outSub?.t).toBe("sub");
    if (outSub?.t === "sub") {
      act(() => {
        rig.socket().receive({ t: "out", sub: outSub.id, mode: "replace", text: "running..." });
        rig.socket().receive({ t: "out", sub: outSub.id, mode: "append", text: "\n2 passed" });
      });
      expect(await screen.findByText(/running\.\.\./)).toBeTruthy();
      expect(screen.getByText(/2 passed/)).toBeTruthy();
    }

    cleanup();
    if (outSub?.t === "sub") {
      expect(rig.frames).toContainEqual({ t: "unsub", id: outSub.id });
    }
  });

  it("hides Load earlier messages once threads.history returns hasOlder: false", async () => {
    const rig = mountThread((snap) => ({ ...snap, hasOlder: true }));
    const user = userEvent.setup();

    const loadButton = screen.getByRole("button", { name: "Load earlier messages" });
    await user.click(loadButton);

    const req = rig.requests("threads.history").at(-1)!;
    expect(req.params).toMatchObject({ threadId: rig.snapshot.thread.id, beforeOrdinal: 1 });
    act(() => {
      rig.socket().receive({
        t: "res",
        id: req.id,
        ok: true,
        result: { runs: [], items: [], requests: [], hasOlder: false },
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();
    });
  });

  it("keeps the text the reader is at in place when earlier messages are put above it", async () => {
    const rig = mountThread((snap) => ({
      ...snap,
      runs: snap.runs.map((run) => ({ ...run, ordinal: run.ordinal + 2 })),
      hasOlder: true,
    }));
    const log = screen.getByRole("log", { name: "Conversation transcript" });
    Object.defineProperties(log, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => document.querySelectorAll(".run").length * 800 },
      scrollTop: { value: 120, writable: true },
    });
    fireEvent.scroll(log);
    const turns = document.querySelectorAll(".run").length;

    await userEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    const first = rig.snapshot.runs[0]!;
    await act(async () => {
      rig.socket().receive({
        t: "res",
        id: rig.requests("threads.history").at(-1)!.id,
        ok: true,
        result: {
          runs: [1, 2].map((ordinal) => ({ ...first, id: `early-${ordinal}`, ordinal })),
          items: [],
          requests: [],
          hasOlder: false,
        },
      });
    });

    expect(document.querySelectorAll(".run")).toHaveLength(turns + 2);
    expect(log.scrollTop).toBe(120 + 2 * 800);
  });

  it("offers earlier messages again when a reconnect leaves a hole behind the loaded pages", async () => {
    const turns = (from: number, to: number) => {
      const ordinals = Array.from({ length: to - from + 1 }, (_, index) => from + index);
      return { from, ordinals };
    };
    const part = (snap: ThreadSnapshot, { from, ordinals }: ReturnType<typeof turns>) => ({
      runs: ordinals.map((ordinal) => ({
        ...snap.runs[0]!,
        id: `turn-${ordinal}`,
        ordinal,
        status: "completed" as const,
        input: { text: `question ${ordinal}`, attachments: [] },
      })),
      items: [],
      requests: [],
      hasOlder: from > 1,
    });
    const rig = mountThread((snap) => ({ ...snap, ...part(snap, turns(21, 30)) }));
    const user = userEvent.setup();
    const shown = () =>
      [...document.querySelectorAll(".run .user-msg")].map((node) =>
        Number(node.textContent?.replace("question ", "")),
      );
    const loadEarlier = async (from: number, to: number) => {
      await user.click(screen.getByRole("button", { name: "Load earlier messages" }));
      const request = rig.requests("threads.history").at(-1)!;
      await act(async () => {
        rig.socket().receive({
          t: "res",
          id: request.id,
          ok: true,
          result: part(rig.snapshot, turns(from, to)),
        });
      });
      return request.params;
    };
    const reconnectWith = (from: number, to: number) => {
      const sub = rig.frames.find((frame) => frame.t === "sub" && frame.topic.kind === "thread");
      if (sub?.t !== "sub") throw new Error("The thread is not subscribed");
      const data = { ...rig.snapshot, ...part(rig.snapshot, turns(from, to)) };
      act(() => rig.socket().receive({ t: "snap", sub: sub.id, seq: 900 + to, data }));
    };

    await loadEarlier(1, 20);
    expect(shown()).toEqual(turns(1, 30).ordinals);
    expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();

    reconnectWith(51, 60);
    expect(shown()).toEqual(turns(51, 60).ordinals);
    expect(await loadEarlier(31, 50)).toMatchObject({ beforeOrdinal: 51 });
    expect(shown()).toEqual(turns(31, 60).ordinals);

    // The same turns again, but fewer of them fit into the snapshot.
    reconnectWith(58, 60);
    expect(shown()).toEqual([58, 59, 60]);
    expect(await loadEarlier(38, 57)).toMatchObject({ beforeOrdinal: 58 });
    expect(shown()).toEqual(turns(38, 60).ordinals);
  });

  it("disables revert while running, and confirms threads.revert when idle", async () => {
    mountThread();
    const disabledRevertButtons = screen.getAllByRole("button", {
      name: "Revert to before this turn",
    });
    expect(disabledRevertButtons[0]?.hasAttribute("disabled")).toBe(true);
    cleanup();

    const idleRig = mountThread((snap) => ({
      ...snap,
      thread: { ...snap.thread, status: "idle" },
      runs: snap.runs.map((run) => ({ ...run, status: "completed" as const })),
      requests: [],
    }));
    const user = userEvent.setup();

    const revertButtons = screen.getAllByRole("button", { name: "Revert to before this turn" });
    expect(revertButtons[0]?.hasAttribute("disabled")).toBe(false);
    await user.click(revertButtons[0]!);

    const dialog = screen.getByRole("dialog", { name: "Revert to before this turn?" });
    await user.click(within(dialog).getByRole("button", { name: "Revert workspace" }));

    const req = idleRig.requests("threads.revert").at(-1)!;
    expect(req.params).toEqual({ threadId: idleRig.snapshot.thread.id, runId: "run-1" });
    act(() => {
      idleRig.socket().receive({ t: "res", id: req.id, ok: true, result: { ok: true } });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Workspace reverted")).toBeTruthy();
  });

  it("offers Stop in an idle thread for agents that the server counts and no item shows", async () => {
    const rig = mountThread((snap) => ({
      ...snap,
      thread: { ...snap.thread, status: "idle", agentsAtWork: 1 },
      runs: snap.runs.map((run) => ({ ...run, status: "completed" as const })),
      requests: [],
      items: [],
    }));
    fireEvent.click(screen.getByRole("button", { name: "Stop the agents at work" }));
    await waitFor(() => expect(rig.requests("threads.interrupt")).toHaveLength(1));

    const sub = rig.frames.find((frame) => frame.t === "sub" && frame.topic.kind === "thread");
    const thread = { ...rig.snapshot.thread, agentsAtWork: 0 };
    act(() =>
      rig.socket().receive({
        t: "ev",
        sub: sub?.t === "sub" ? sub.id : 0,
        seq: 2,
        event: { type: "thread.upserted", thread },
      }),
    );
    expect(screen.queryByRole("button", { name: "Stop the agents at work" })).toBeNull();
  });

  it("offers Stop in an idle thread while an agent of an ended turn goes on", async () => {
    const rig = mountThread((snap) => ({
      ...snap,
      thread: { ...snap.thread, status: "idle" },
      runs: snap.runs.map((run) => ({ ...run, status: "completed" as const })),
      requests: [],
      items: [
        {
          runId: snap.runs[0]!.id,
          item: {
            id: "agent-1",
            type: "subagent",
            status: "running",
            name: "Explore",
            description: "read the parser",
          },
        },
      ],
    }));
    fireEvent.click(screen.getByRole("button", { name: "Stop the agents at work" }));
    await waitFor(() => expect(rig.requests("threads.interrupt")).toHaveLength(1));
  });

  it("nests subagent children inside .subagent__body and groups consecutive quiet tools", () => {
    mountThread((snap) => ({
      ...snap,
      items: [
        {
          runId: "run-1",
          item: {
            id: "tool-1",
            type: "tool_call",
            status: "completed",
            toolName: "Read",
            kind: "read",
            title: "a.ts",
          },
        },
        {
          runId: "run-1",
          item: {
            id: "tool-2",
            type: "tool_call",
            status: "completed",
            toolName: "Search",
            kind: "search",
            title: "b.ts",
          },
        },
        {
          runId: "run-1",
          item: {
            id: "sub-1",
            type: "subagent",
            status: "completed",
            name: "explorer",
            description: "Scan event callers",
            summary: "Found 3 callers",
          },
        },
        {
          runId: "run-1",
          item: {
            id: "sub-child-1",
            type: "tool_call",
            status: "completed",
            parentItemId: "sub-1",
            toolName: "Read",
            kind: "read",
            title: "nested-only.ts",
          },
        },
      ],
    }));

    const toolGroups = document.querySelectorAll(".tools");
    expect(toolGroups).toHaveLength(1);
    expect(toolGroups[0]?.querySelectorAll(".tool")).toHaveLength(2);

    const subagentBody = document.querySelector(".subagent__body");
    expect(subagentBody?.textContent).toContain("Found 3 callers");
    expect(subagentBody?.textContent).toContain("nested-only.ts");
    // Child item should NOT appear twice (only inside subagent body)
    expect(screen.getAllByText("nested-only.ts")).toHaveLength(1);
  });

  it("shows Jump to latest when scrolled away from bottom and opens the diff panel from the changed-files line", async () => {
    const onOpenPanel = vi.fn();
    mountThread(undefined, onOpenPanel);
    const user = userEvent.setup();

    const log = screen.getByRole("log", { name: "Conversation transcript" });
    Object.defineProperty(log, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(log, "scrollTop", { value: 100, writable: true, configurable: true });
    fireEvent.scroll(log);

    const jump = await screen.findByRole("button", { name: "Jump to latest" });
    await user.click(jump);
    expect(log.scrollTop).toBe(1200);

    await user.click(screen.getByRole("button", { name: "Review changes" }));
    expect(onOpenPanel).toHaveBeenCalledWith("diff");
  });

  it("announces turn status politely and never speaks reasoning", async () => {
    const rig = mountThread((snap) => {
      const first = snap.runs[0];
      if (!first) throw new Error("The demo thread has no runs");
      return {
        ...snap,
        requests: [],
        runs: [{ ...first, status: "running" }],
        items: [
          {
            runId: first.id,
            item: {
              id: "think-1",
              type: "reasoning",
              status: "completed",
              text: "private chain of thought",
              streaming: false,
            },
          },
        ],
      };
    });
    const live = document.querySelector('.sr-only[aria-live="polite"]');
    expect(live?.textContent).toBe("");

    const sub = rig.frames.find((frame) => frame.t === "sub" && frame.topic.kind === "thread");
    const first = rig.snapshot.runs[0];
    act(() => {
      if (sub?.t === "sub" && first !== undefined) {
        rig.socket().receive({
          t: "snap",
          sub: sub.id,
          seq: 2,
          data: { ...rig.snapshot, runs: [{ ...first, status: "completed" }] },
        });
      }
    });

    await waitFor(() => expect(live?.textContent).toBe(`Turn ${first?.ordinal ?? 1} completed.`));
    expect(live?.textContent).not.toContain("private chain of thought");
  });

  it("re-primes silently when the announcement mode changes instead of re-reading the history", async () => {
    const rig = mountThread(undefined, undefined, { announcements: "status" });
    const live = document.querySelector('.sr-only[aria-live="polite"]');
    expect(live?.textContent).toBe("");

    act(() => rig.setPreferences({ announcements: "everything" }));
    expect(live?.textContent).toBe("");

    const sub = rig.frames.find((frame) => frame.t === "sub" && frame.topic.kind === "thread");
    const run = rig.snapshot.runs[0];
    act(() => {
      if (sub?.t === "sub" && run !== undefined) {
        rig.socket().receive({
          t: "snap",
          sub: sub.id,
          seq: 2,
          data: {
            ...rig.snapshot,
            items: [
              ...rig.snapshot.items,
              {
                runId: run.id,
                item: {
                  id: "cmd-new",
                  type: "command",
                  status: "completed",
                  command: "pnpm lint",
                  outputTruncated: false,
                },
              },
            ],
          },
        });
      }
    });

    await waitFor(() => expect(live?.textContent).toBe("Command finished: pnpm lint"));
  });

  it("stops the running turn with a bound thread.stop chord and ignores it once the thread is idle", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const running = mountThread(undefined, undefined, {
      keybindings: { "thread.stop": "Mod+Shift+S" },
    });
    fireEvent.keyDown(document.body, { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(running.requests("threads.interrupt")).toHaveLength(1));
    expect(running.requests("threads.interrupt")[0]?.params).toEqual({
      threadId: running.snapshot.thread.id,
      runId: running.snapshot.runs.at(-1)?.id,
    });
    cleanup();

    const idle = mountThread(
      (snap) => ({
        ...snap,
        thread: { ...snap.thread, status: "idle" },
        runs: snap.runs.map((run) => ({ ...run, status: "completed" as const })),
        requests: [],
      }),
      undefined,
      { keybindings: { "thread.stop": "Mod+Shift+S" } },
    );
    const notCancelled = fireEvent.keyDown(document.body, {
      key: "S",
      code: "KeyS",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(notCancelled).toBe(true);
    expect(idle.requests("threads.interrupt")).toHaveLength(0);
  });

  it("stops an agent that waits in the background with the thread.stop chord", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const waiting = mountThread(
      (snap) => ({
        ...snap,
        thread: { ...snap.thread, status: "waiting" },
        runs: snap.runs.map((run) => ({ ...run, status: "completed" as const })),
      }),
      undefined,
      { keybindings: { "thread.stop": "Mod+Shift+S" } },
    );
    fireEvent.keyDown(document.body, { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(waiting.requests("threads.interrupt")).toHaveLength(1));
    expect(waiting.requests("threads.interrupt")[0]?.params).not.toHaveProperty("runId");
  });

  it("keeps Stop off an earlier turn's command while a turn waits, because it would stop that turn", () => {
    const withServer = (waiting: boolean) =>
      mountThread((snap) => ({
        ...snap,
        thread: { ...snap.thread, status: waiting ? "waiting" : "idle" },
        runs: snap.runs.map((run, index) => ({
          ...run,
          status: waiting && index === snap.runs.length - 1 ? "waiting" : "completed",
        })),
        items: [
          {
            runId: snap.runs[0]!.id,
            item: {
              id: "server",
              type: "command",
              status: "running",
              command: "npm run dev",
              outputTruncated: false,
            },
          },
        ],
      }));

    withServer(true);
    expect(screen.queryByRole("button", { name: /^Stop (background work|the turn)$/ })).toBeNull();
    cleanup();
    withServer(false);
    expect(screen.getByRole("button", { name: "Stop background work" })).toBeTruthy();
  });

  it("names the running turn when Stop is pressed in the composer", async () => {
    const running = mountThread();
    await userEvent.click(await screen.findByRole("button", { name: "Stop the running turn" }));
    expect(running.requests("threads.interrupt")[0]?.params).toEqual({
      threadId: running.snapshot.thread.id,
      runId: running.snapshot.runs.at(-1)?.id,
    });
  });

  it("renders each user message once in the demo thread, whose runs already carry user_message items", () => {
    const rig = mountThread();
    const regions = screen.getAllByRole("region", { name: "You" });
    expect(regions).toHaveLength(rig.snapshot.runs.length);
    for (const run of rig.snapshot.runs) {
      expect(screen.getAllByText(run.input.text)).toHaveLength(1);
    }
  });

  it("shows the user's own message for a provider that never emits a user_message item", () => {
    mountThread((snap) => ({
      ...snap,
      items: snap.items.filter((entry) => entry.item.type !== "user_message"),
    }));
    const first = screen.getAllByRole("region", { name: "You" })[0];
    expect(first?.textContent).toContain("Find out why slow clients get disconnected.");
  });

  it("introduces an empty thread and puts a picked example prompt in the draft without sending", () => {
    const rig = mountThread((snap) => ({
      ...snap,
      runs: [],
      items: [],
      requests: [],
      hasOlder: false,
    }));
    const sentBefore = rig.frames.filter((frame) => frame.t === "req").length;

    expect(screen.getByRole("heading", { name: "Start the conversation" })).toBeTruthy();
    expect(screen.getByText(/mode:/)).toBeTruthy();
    const examples = within(screen.getByRole("group", { name: "Example prompts" }));
    const pick = examples.getAllByRole("button")[1]!;
    fireEvent.click(pick);

    const draft = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(draft.value).toBe(pick.textContent);
    expect(document.activeElement).toBe(draft);
    expect(rig.frames.filter((frame) => frame.t === "req").length).toBe(sentBefore);
  });
  it("heads the thread with its title, who is working, how freely and on which branch", () => {
    const rig = mountThread((snap) => ({
      ...snap,
      thread: {
        ...snap.thread,
        mode: "ask",
        worktree: { path: "C:/work/chorus-wt", branch: "chorus/ws-backpressure", baseRef: "main" },
      },
    }));
    const region = screen.getByRole("region", { name: "Thread" });
    const title = within(region).getByRole("heading", {
      level: 1,
      name: rig.snapshot.thread.title,
    });
    const meta = title.parentElement?.querySelector(".thread__meta");
    expect(meta?.textContent).toContain("Claude");
    expect(meta?.textContent).toContain("Ask before changes");
    expect(meta?.textContent).toContain("chorus/ws-backpressure");
  });

  it("leaves the branch chip out when the thread works in the project checkout", () => {
    mountThread((snap) => ({ ...snap, thread: { ...snap.thread, worktree: null } }));
    expect(document.querySelector(".thread__meta .thread-chip--mono")).toBeNull();
  });

  it("says in its head that the thread is light, and what that leaves out", () => {
    const meta = () => document.querySelector<HTMLElement>(".thread__meta")!;
    const shown = () => meta().textContent;
    mountThread((snap) => ({ ...snap, thread: { ...snap.thread, light: true } }));
    expect(within(meta()).getByTitle(/^Leaves out your own hooks/).textContent).toBe("Light");
    cleanup();

    mountThread();
    expect(shown()).not.toContain("Light");
    cleanup();

    // A provider without such a mode starts the thread in full, whatever the thread says.
    mountThread((snap) => ({
      ...snap,
      thread: { ...snap.thread, light: true, profileId: "agy" },
    }));
    expect(shown()).not.toContain("Light");
    cleanup();

    // How a team's threads start is the team's rule.
    const team = { runId: "team-run-1", taskId: null, role: "conductor" } as const;
    mountThread((snap) => ({ ...snap, thread: { ...snap.thread, light: true, team } }));
    expect(shown()).not.toContain("Light");
  });

  it.each(["{Enter}", "a click on Send"])(
    "never answers a request with the message typed after %s sent the last one",
    async (sendWith) => {
      vi.useFakeTimers({ toFake: ["performance"] });
      const rig = mountThread((snap) => ({ ...snap, requests: snap.requests.map(asOpenApproval) }));
      act(() => vi.advanceTimersByTime(3_000));
      const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
      await userEvent.type(box, "go");
      if (sendWith === "{Enter}") await userEvent.keyboard(sendWith);
      else await userEvent.click(screen.getByRole("button", { name: "Queue message" }));
      expect(rig.requests("threads.send")).toHaveLength(1);

      await userEvent.keyboard("any");

      expect(rig.requests("threads.respond")).toHaveLength(0);
      expect(box.value).toBe("any");
    },
  );

  it("docks an open request above the composer, away from the transcript", () => {
    mountThread();
    const dock = screen.getByRole("group", { name: "Waiting for your answer" });
    expect(within(dock).getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("log", { name: "Conversation transcript" }).contains(dock)).toBe(false);
    expect(dock.nextElementSibling?.className).toContain("composer-wrap");
  });
});
