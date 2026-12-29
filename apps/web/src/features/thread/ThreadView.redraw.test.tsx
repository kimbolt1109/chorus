import {
  DEFAULT_PREFERENCES,
  type Preferences,
  type RequestState,
  type Run,
  type ThreadEvent,
  type ThreadSnapshot,
  type TurnItem,
} from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import * as diff from "@/ui/display/Diff";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import * as markdown from "./markdown";
import { ThreadView } from "./ThreadView";
import * as workLog from "./workLog";

vi.mock("@/ui/display/Diff", { spy: true });
vi.mock("./markdown", { spy: true });
vi.mock("./workLog", { spy: true });

const THREAD = createDemoData().shell.threads.find((entry) => entry.id === "backpressure")!;

function turn(ordinal: number, status: Run["status"] = "completed"): Run {
  return {
    id: `run-${ordinal}`,
    threadId: THREAD.id,
    ordinal,
    status,
    input: { text: `question ${ordinal}`, attachments: [] },
    model: { model: "opus-5.5" },
    mode: "ask",
    checkpointRef: ordinal === 1 ? "refs/checkpoint" : null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: "2026-12-06T10:00:01.000Z",
    endedAt: status === "running" ? null : "2026-12-06T10:00:09.000Z",
  };
}

const reply = (id: string, text: string): TurnItem => ({
  id,
  type: "assistant_message",
  status: "completed",
  text,
  streaming: false,
});
const read = (id: string, title: string, parentItemId?: string): TurnItem => ({
  id,
  type: "tool_call",
  status: "completed",
  toolName: "Read",
  kind: "read",
  title,
  resultPreview: "the text of the file",
  parentItemId,
});
const EDIT: TurnItem = {
  id: "edit",
  type: "file_change",
  status: "completed",
  changes: [{ path: "src/four.ts", kind: "modify", diff: "@@ -1 +1 @@\n-old\n+new" }],
};
const HELPER: TurnItem = {
  id: "helper",
  type: "subagent",
  status: "completed",
  name: "explorer",
  description: "Look around",
};
const REQUEST: RequestState = {
  threadId: THREAD.id,
  runId: "run-1",
  request: {
    kind: "approval",
    id: "req-1",
    subject: "command",
    title: "Run tests",
    detail: "pnpm test",
    options: [{ id: "yes", label: "Allow once", kind: "allow_once" }],
    openedAt: "2026-12-06T10:00:05.000Z",
  },
  status: "open",
  decision: null,
  resolvedAt: null,
};

/** Three turns, the last one still running, with a stream a test can feed. */
function mountThread() {
  const fixture = rpcFixture();
  const { shell } = createDemoData();
  const snapshot: ThreadSnapshot = {
    thread: { ...THREAD, status: "running" },
    runs: [turn(1), turn(2), turn(3, "running")],
    items: [
      { runId: "run-1", item: reply("a1", "first answer") },
      { runId: "run-1", item: read("t1", "one.ts") },
      { runId: "run-1", item: HELPER },
      {
        runId: "run-1",
        item: { id: "rq", type: "request", status: "completed", requestId: "req-1" },
      },
      { runId: "run-2", item: reply("a2", "second answer") },
      { runId: "run-2", item: read("t2", "two.ts") },
      { runId: "run-3", item: reply("a3", "third answer") },
      { runId: "run-3", item: read("t3", "three.ts") },
      { runId: "run-3", item: EDIT },
      { runId: "run-3", item: reply("a4", "still wri") },
    ],
    requests: [REQUEST],
    hasOlder: false,
  };
  const tree = (preferences: Partial<Preferences> = {}) => (
    <PreferencesContext
      value={{
        preferences: { ...DEFAULT_PREFERENCES, ...preferences },
        ready: true,
        error: null,
        reload: async () => undefined,
        updatePreferences: async () => DEFAULT_PREFERENCES,
      }}
    >
      <RpcProvider client={fixture.client}>
        <ToastProvider>
          {/* The app hands over a new function whenever it renders. */}
          <ThreadView threadId={THREAD.id} onOpenPanel={() => undefined} />
        </ToastProvider>
      </RpcProvider>
    </PreferencesContext>
  );
  const view = render(tree());
  const subs = new Map<string, number>();
  let seq = 1;
  act(() => {
    fixture.socket().open();
    for (const frame of fixture.frames) {
      if (frame.t !== "sub") continue;
      subs.set(frame.topic.kind, frame.id);
      if (frame.topic.kind !== "shell" && frame.topic.kind !== "thread") continue;
      const data = frame.topic.kind === "shell" ? shell : snapshot;
      fixture.socket().receive({ t: "snap", sub: frame.id, seq, data });
      fixture.socket().receive({ t: "sync", sub: frame.id, seq });
    }
  });
  vi.mocked(markdown.renderMarkdown).mockClear();
  vi.mocked(workLog.workSummary).mockClear();
  vi.mocked(diff.diffStat).mockClear();
  return {
    emit: (...events: ThreadEvent[]) =>
      act(() => {
        for (const event of events) {
          seq += 1;
          fixture.socket().receive({ t: "ev", sub: subs.get("thread")!, seq, event });
        }
      }),
    /** What the server streams for one item, to the page that asked for it. */
    stream: (itemId: string, mode: "replace" | "append", text: string) =>
      act(() => {
        const asked = fixture.frames.find(
          (frame) =>
            frame.t === "sub" && frame.topic.kind === "output" && frame.topic.itemId === itemId,
        );
        if (asked?.t !== "sub") throw new Error(`Nothing listens to ${itemId}`);
        fixture.socket().receive({ t: "out", sub: asked.id, mode, text });
      }),
    renderAgain: (preferences?: Partial<Preferences>) => view.rerender(tree(preferences)),
  };
}

/** The same thread, 1,000 px high in a 400 px window, whose height a test changes by hand. */
function mountMeasuredThread() {
  const watched: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        watched.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const rig = mountThread();
  vi.unstubAllGlobals();
  const log = screen.getByRole("log", { name: "Conversation transcript" });
  let height = 1_000;
  let top = 600;
  Object.defineProperties(log, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (to: number) => (top = Math.min(to, height - 400)) },
  });
  return {
    rig,
    log,
    grow: (pixels: number) => {
      height += pixels;
      log.scrollTop = top;
      act(() => watched.forEach((callback) => callback()));
    },
    scrollTo: (to: number) => {
      log.scrollTop = to;
      fireEvent.scroll(log);
    },
  };
}

const upsert = (runId: string, item: TurnItem): ThreadEvent => ({
  type: "item.upserted",
  runId,
  item,
});
const turnBlock = (ordinal: number) => screen.getByRole("region", { name: `Turn ${ordinal}` });
const drawnMessages = () => vi.mocked(markdown.renderMarkdown).mock.calls.map(([text]) => text);
/** Every turn here has one work log, so each call stands for one turn that was drawn again. */
const drawnTurns = () =>
  vi.mocked(workLog.workSummary).mock.calls.map(([entries]) => entries[0]?.runId);

afterEach(cleanup);

describe("ThreadView while a reply streams in", () => {
  it("draws the growing message and nothing else", () => {
    const rig = mountThread();
    rig.emit(upsert("run-3", reply("a4", "still writing")));

    expect(screen.getByText("still writing")).toBeTruthy();
    expect(drawnMessages()).toEqual(["still writing"]);
    expect(drawnTurns()).toEqual(["run-3"]);
  });

  it("draws only the message when the text comes over the live stream", async () => {
    const rig = mountThread();
    rig.emit(
      upsert("run-3", {
        ...reply("a4", "still wri"),
        status: "running",
        streaming: true,
      } as TurnItem),
    );
    vi.mocked(markdown.renderMarkdown).mockClear();
    vi.mocked(workLog.workSummary).mockClear();

    rig.stream("a4", "replace", "still writing");

    expect(await screen.findByText("still writing")).toBeTruthy();
    expect(drawnMessages()).toEqual(["still writing"]);
    expect(drawnTurns()).toEqual([]);
  });

  it("does not count the changed lines of the turn's edits again", () => {
    const rig = mountThread();
    expect(
      within(screen.getByRole("group", { name: "Changed files" })).getByText("+1"),
    ).toBeTruthy();

    rig.emit(upsert("run-3", reply("a4", "still writing")));
    expect(diff.diffStat).not.toHaveBeenCalled();

    rig.emit(upsert("run-3", { ...EDIT, status: "failed" }));
    expect(diff.diffStat).toHaveBeenCalled();
  });

  it("draws no turn again when only the page around it changes", () => {
    const rig = mountThread();
    rig.renderAgain();
    rig.emit({ type: "thread.upserted", thread: { ...THREAD, status: "running", title: "New" } });

    expect(screen.getByRole("heading", { name: "New" })).toBeTruthy();
    expect(drawnMessages()).toEqual([]);
    expect(drawnTurns()).toEqual([]);
  });
});

describe("ThreadView and turns that are off screen", () => {
  const skippable = () =>
    [...document.querySelectorAll(".run")].map((run) => run.classList.contains("run--earlier"));

  it("lets the page skip every turn but the newest", () => {
    const rig = mountThread();
    expect(skippable()).toEqual([true, true, false]);

    rig.emit({ type: "run.upserted", run: turn(4, "running") });
    expect(skippable()).toEqual([true, true, true, false]);
  });

  it("stays at the bottom when a turn gets its real height late, unless the reader left", () => {
    const { log, grow, scrollTo } = mountMeasuredThread();
    grow(500);
    expect(log.scrollTop).toBe(1_100);

    scrollTo(200);
    grow(500);
    expect(log.scrollTop).toBe(200);
  });
});

describe("ThreadView when the reader opens a row at the bottom", () => {
  const lastTurn = () => within(screen.getByRole("region", { name: "Turn in progress" }));
  const openRow = () => fireEvent.click(lastTurn().getByText("three.ts"));
  const jump = () => screen.queryByRole("button", { name: "Jump to latest" });

  it("leaves the row where it is, also while the reply below it grows", () => {
    const { rig, log, grow } = mountMeasuredThread();
    openRow();
    grow(570);
    expect(log.scrollTop).toBe(600);
    expect(jump()).toBeTruthy();

    rig.emit(upsert("run-3", reply("a4", "still writing")));
    grow(40);
    expect(log.scrollTop).toBe(600);
  });

  it("does not scroll when a folded work log is opened again", () => {
    const { log, grow } = mountMeasuredThread();
    const fold = lastTurn().getByRole("button", { expanded: true });
    fireEvent.click(fold);
    grow(-300);
    fireEvent.scroll(log);
    expect(log.scrollTop).toBe(300);

    fireEvent.click(fold);
    grow(300);
    expect(log.scrollTop).toBe(300);
  });

  it("keeps following when the opened row takes almost no room", () => {
    const { rig, log, grow } = mountMeasuredThread();
    openRow();
    grow(30);
    expect(jump()).toBeNull();

    rig.emit(upsert("run-3", reply("a4", "still writing")));
    expect(log.scrollTop).toBe(630);
  });

  it("follows again once the reader is back at the end", () => {
    const { log, grow } = mountMeasuredThread();
    openRow();
    grow(570);
    fireEvent.click(jump()!);
    fireEvent.scroll(log);
    expect(log.scrollTop).toBe(1_170);

    grow(500);
    expect(log.scrollTop).toBe(1_670);
  });
});

describe("ThreadView keeps earlier turns up to date", () => {
  it("shows the receipt of a request that is answered late", () => {
    const rig = mountThread();
    expect(within(turnBlock(1)).queryByText("Allowed")).toBeNull();

    rig.emit({
      type: "request.upserted",
      request: {
        ...REQUEST,
        status: "answered",
        decision: { type: "option", optionId: "yes" },
        resolvedAt: "2026-12-06T10:00:06.000Z",
      },
    });

    expect(within(turnBlock(1)).getByText("Allowed")).toBeTruthy();
  });

  it("shows a step that a subagent of an earlier turn adds", () => {
    const rig = mountThread();
    rig.emit(upsert("run-1", read("t9", "nested.ts", "helper")));
    expect(turnBlock(1).querySelector(".subagent__body")?.textContent).toContain("nested.ts");

    rig.emit(upsert("run-1", read("t9", "renamed.ts", "helper")));
    expect(turnBlock(1).querySelector(".subagent__body")?.textContent).toContain("renamed.ts");
  });

  it("shows a corrected message, a failure and the end of the running turn", () => {
    const rig = mountThread();
    rig.emit(
      upsert("run-2", reply("a2", "corrected answer")),
      {
        type: "run.upserted",
        run: {
          ...turn(2, "failed"),
          failure: { class: "unknown", message: "It broke", retryable: false },
        },
      },
      { type: "run.upserted", run: turn(3) },
    );

    expect(within(turnBlock(2)).getByText("corrected answer")).toBeTruthy();
    expect(within(turnBlock(2)).getByText("It broke")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Agent is working" })).toBeNull();
  });

  it("lets every turn follow the thread's state and the display mode", () => {
    const rig = mountThread();
    const revert = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Revert/ });
    expect(revert().disabled).toBe(true);
    rig.emit({ type: "thread.upserted", thread: { ...THREAD, status: "idle" } });
    expect(revert().disabled).toBe(false);

    rig.renderAgain({ toolDisplay: "hide_all" });
    expect(screen.queryByText("one.ts")).toBeNull();
    expect(screen.queryByText("two.ts")).toBeNull();
  });
});
