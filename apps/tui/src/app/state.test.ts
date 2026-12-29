import {
  OUTPUT_TAIL_CHARS,
  type Project,
  type Run,
  type Thread,
  type ThreadSnapshot,
  type TurnItem,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  createAppState,
  openRequest,
  sidebarRows,
  sidebarThreads,
  threadBusy,
  withOutput,
  withThreadEvent,
  type AppState,
} from "./state.js";

export function makeThread(partial: Partial<Thread> & { id: string }): Thread {
  return {
    projectId: null,
    title: partial.id,
    profileId: "claude-default",
    model: { model: "claude-opus-5" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

export function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    path: `C:/work/${id}`,
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
}

function makeRun(partial: Partial<Run> & { id: string; ordinal: number; threadId: string }): Run {
  return {
    status: "completed",
    input: { text: "hi", attachments: [] },
    model: { model: "claude-opus-5" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:00:01.000Z",
    endedAt: "2026-12-01T10:00:05.000Z",
    ...partial,
  };
}

function state(options: { threads?: Thread[]; projects?: Project[] } = {}): AppState {
  const state = createAppState({ serverUrl: "http://127.0.0.1:4317" });
  return {
    ...state,
    shell: {
      projects: options.projects ?? [],
      threads: options.threads ?? [],
      teamRuns: [],
      providers: [],
    },
  };
}

describe("sidebar", () => {
  it("groups working, pinned, scratch, projects, snoozed and settled in that order", () => {
    const project = makeProject("p1", "Alpha");
    const rows = sidebarRows({
      projects: [project],
      threads: [
        makeThread({ id: "working", status: "running", projectId: "p1" }),
        makeThread({ id: "pinned", pinned: true, projectId: "p1" }),
        makeThread({ id: "scratch", scratch: true }),
        makeThread({ id: "project", projectId: "p1" }),
        makeThread({ id: "snoozed", lifecycle: "snoozed", projectId: "p1" }),
        makeThread({ id: "settled", lifecycle: "settled", projectId: "p1" }),
        makeThread({ id: "archived", archived: true, projectId: "p1" }),
      ],
      teamRuns: [],
      providers: [],
    });
    expect(rows.filter((row) => row.kind === "header").map((row) => row.label)).toEqual([
      "Working",
      "Pinned",
      "Scratch",
      "Alpha",
      "Snoozed",
      "Settled",
    ]);
    expect(rows.some((row) => row.label === "archived")).toBe(false);
  });

  it("orders by explicit sort order first, then by recency", () => {
    const project = makeProject("p1", "Alpha");
    const threads = [
      makeThread({ id: "old", projectId: "p1", updatedAt: "2026-12-01T10:00:00.000Z" }),
      makeThread({ id: "new", projectId: "p1", updatedAt: "2026-12-09T10:00:00.000Z" }),
      makeThread({
        id: "first",
        projectId: "p1",
        updatedAt: "2026-12-02T10:00:00.000Z",
        sortOrder: 1,
      }),
    ];
    expect(
      sidebarThreads({ projects: [project], threads, teamRuns: [], providers: [] }).map(
        (t) => t.id,
      ),
    ).toEqual(["first", "new", "old"]);
  });

  it("keeps a thread reachable when its project is gone", () => {
    const rows = sidebarRows({
      projects: [],
      threads: [makeThread({ id: "orphan", projectId: "deleted" })],
      teamRuns: [],
      providers: [],
    });
    expect(rows.map((row) => row.label)).toEqual(["No project", "orphan"]);
  });
});

describe("derived state", () => {
  it("reports busy only while the thread is running, starting or waiting", () => {
    expect(threadBusy(state())).toBe(false);
    expect(
      threadBusy({
        ...state(),
        thread: { thread: makeThread({ id: "t", status: "running" }) } as ThreadSnapshot,
      }),
    ).toBe(true);
  });

  it("returns the oldest open request and ignores resolved ones", () => {
    const thread = makeThread({ id: "t" });
    const snapshot: ThreadSnapshot = {
      thread,
      runs: [],
      items: [],
      requests: [
        {
          threadId: "t",
          runId: "r1",
          status: "open",
          decision: null,
          resolvedAt: null,
          request: {
            kind: "approval",
            id: "newer",
            subject: "command",
            title: "Run",
            detail: "",
            options: [{ id: "o", label: "Allow", kind: "allow_once" }],
            openedAt: "2026-12-01T10:00:02.000Z",
          },
        },
        {
          threadId: "t",
          runId: "r1",
          status: "open",
          decision: null,
          resolvedAt: null,
          request: {
            kind: "approval",
            id: "older",
            subject: "command",
            title: "Run",
            detail: "",
            options: [{ id: "o", label: "Allow", kind: "allow_once" }],
            openedAt: "2026-12-01T10:00:01.000Z",
          },
        },
        {
          threadId: "t",
          runId: "r1",
          status: "answered",
          decision: { type: "option", optionId: "o" },
          resolvedAt: "2026-12-01T10:00:03.000Z",
          request: {
            kind: "approval",
            id: "answered",
            subject: "command",
            title: "Run",
            detail: "",
            options: [{ id: "o", label: "Allow", kind: "allow_once" }],
            openedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      ],
      hasOlder: false,
    };
    expect(openRequest({ ...state(), thread: snapshot })?.request.id).toBe("older");
  });
});

describe("live output", () => {
  it("appends chunks and replaces when the subscription restarts", () => {
    const first = withOutput(state(), "item-1", "a", "append");
    const second = withOutput(first, "item-1", "b", "append");
    expect(second.liveOutput["item-1"]).toBe("ab");
    const replaced = withOutput(second, "item-1", "fresh", "replace");
    expect(replaced.liveOutput["item-1"]).toBe("fresh");
  });

  it("lets go of a command's live output once its finished item carries the preview", () => {
    const snapshot: ThreadSnapshot = {
      thread: makeThread({ id: "t" }),
      runs: [makeRun({ id: "r1", ordinal: 1, threadId: "t" })],
      items: [],
      requests: [],
      hasOlder: false,
    };
    const upsert = (from: AppState, status: "running" | "completed", outputPreview?: string) =>
      withThreadEvent(from, {
        type: "item.upserted",
        runId: "r1",
        item: {
          id: "c1",
          type: "command",
          command: "pnpm test",
          status,
          outputTruncated: false,
          ...(outputPreview === undefined ? {} : { outputPreview }),
        },
      });
    const live = withOutput({ ...state(), thread: snapshot }, "c1", "long output", "append");

    expect(upsert(live, "running").liveOutput["c1"]).toBe("long output");
    expect(upsert(live, "completed").liveOutput["c1"]).toBe("long output");
    expect(upsert(live, "completed", "tail").liveOutput).not.toHaveProperty("c1");
  });

  it("lets go of a thought's live text once it has finished", () => {
    const snapshot: ThreadSnapshot = {
      thread: makeThread({ id: "t1" }),
      runs: [],
      items: [],
      requests: [],
      hasOlder: false,
    };
    const upsert = (from: AppState, streaming: boolean): AppState =>
      withThreadEvent(from, {
        type: "item.upserted",
        runId: "r1",
        item: {
          id: "th1",
          type: "reasoning",
          status: streaming ? "running" : "completed",
          text: "why",
          streaming,
        },
      });
    const live = withOutput({ ...state(), thread: snapshot }, "th1", "why not", "append");

    expect(upsert(live, true).liveOutput["th1"]).toBe("why not");
    expect(upsert(live, false).liveOutput).not.toHaveProperty("th1");
  });

  it("keeps only the newest output of a chatty command", () => {
    const full = withOutput(state(), "item-1", "a".repeat(OUTPUT_TAIL_CHARS), "append");
    const more = withOutput(full, "item-1", "END", "append");
    expect(more.liveOutput["item-1"]).toHaveLength(OUTPUT_TAIL_CHARS);
    expect(more.liveOutput["item-1"]?.endsWith("aEND")).toBe(true);
  });
});

describe("thread events", () => {
  it("upserts an item into the snapshot", () => {
    const thread = makeThread({ id: "t" });
    const run = makeRun({ id: "r1", ordinal: 1, threadId: "t" });
    const snapshot: ThreadSnapshot = {
      thread,
      runs: [run],
      items: [],
      requests: [],
      hasOlder: false,
    };
    const item: TurnItem = {
      id: "i1",
      type: "assistant_message",
      status: "completed",
      text: "hello",
      streaming: false,
    };
    const next = withThreadEvent(
      { ...state(), thread: snapshot },
      {
        type: "item.upserted",
        runId: "r1",
        item,
      },
    );
    expect(next.thread?.items).toHaveLength(1);
    expect(next.thread?.items[0]?.item).toEqual(item);
  });

  it("drops the thread when the server removes it", () => {
    const thread = makeThread({ id: "t" });
    const snapshot: ThreadSnapshot = { thread, runs: [], items: [], requests: [], hasOlder: false };
    const next = withThreadEvent(
      { ...state(), thread: snapshot },
      {
        type: "thread.removed",
        threadId: "t",
      },
    );
    expect(next.thread).toBeNull();
  });
});
