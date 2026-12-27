import type { RequestState, RuntimeRequest, Thread, ThreadSnapshot } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTextInput, insertText } from "@/ui/textInput.js";
import { createTheme } from "@/ui/theme.js";
import { createAppState, type AppState } from "@/app/state.js";
import { renderLayout, shortPath, LAYOUT } from "./layout.js";

const theme = createTheme({ noColor: true, ascii: false });

function thread(partial: Partial<Thread> = {}): Thread {
  return {
    id: "t1",
    projectId: null,
    title: "Refactor the parser",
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
    scratch: true,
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
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...partial,
  };
}

const approval: RequestState = {
  threadId: "t1",
  runId: "r1",
  status: "open",
  decision: null,
  resolvedAt: null,
  request: {
    kind: "approval",
    id: "req-1",
    subject: "command",
    title: "Run the test suite",
    detail: "pnpm test --filter core",
    options: [
      { id: "o1", label: "Allow once", kind: "allow_once" },
      { id: "o2", label: "Deny", kind: "reject_once" },
    ],
    openedAt: "2026-12-21T10:00:00.000Z",
  },
};

function state(
  options: { thread?: ThreadSnapshot | null; requests?: RequestState[] } = {},
): AppState {
  const base = createAppState({ serverUrl: "http://127.0.0.1:4317" });
  const snapshot =
    options.thread === undefined
      ? {
          thread: thread(),
          runs: [],
          items: [],
          requests: options.requests ?? [],
          hasOlder: false,
        }
      : options.thread;
  return {
    ...base,
    shell: { projects: [], threads: [thread()], teamRuns: [], providers: [] },
    thread: snapshot,
  };
}

function render(appState: AppState, width: number, height: number) {
  return renderLayout({ width, height, theme, now: 1_700_000_000_000, state: appState });
}

function text(appState: AppState, width: number, height: number): string {
  return render(appState, width, height)
    .frame.rows.map((row) => stripAnsi(row))
    .join("\n");
}

describe("workbench layout", () => {
  it("fills exactly the requested screen with equal-width rows", () => {
    const { frame } = render(state(), 100, 30);
    expect(frame.rows).toHaveLength(30);
    for (const row of frame.rows) expect(visibleWidth(row)).toBe(100);
  });

  it("shows the info sidebar on the right only on wide screens", () => {
    const withTokens = state({
      thread: {
        thread: thread({ tokens: { inputTokens: 1000, outputTokens: 100 } }),
        runs: [],
        items: [],
        requests: [],
        hasOlder: false,
      },
    });
    const wide = text(withTokens, 140, 30);
    expect(wide).toContain("Refactor the parser");
    expect(wide).toContain("Context");
    const narrow = text(withTokens, LAYOUT.MIN_SIDEBAR_SCREEN - 1, 30);
    expect(narrow).not.toContain("Context");
  });

  it("shows Context and Connected sections in the sidebar when data exists", () => {
    const withTokens = {
      ...state(),
      thread: {
        thread: thread({
          tokens: {
            inputTokens: 1000,
            outputTokens: 100,
            cachedInputTokens: 900,
            contextTokens: 1100,
            contextWindow: 2000,
          },
        }),
        runs: [],
        items: [],
        requests: [],
        hasOlder: false,
      },
    };
    const body = text(withTokens, 140, 30);
    expect(body).toContain("Context");
    expect(body).toContain("1,100 tokens");
    expect(body).toContain("55% used");
    expect(body).toContain("90.0% cached");
  });

  it("does not show the sessions sidebar on the home screen", () => {
    const home = { ...createAppState({ serverUrl: "http://127.0.0.1:4317" }) };
    const homeText = text(home, 140, 30);
    expect(homeText).toContain("Uriel");
    expect(homeText).not.toContain("Sessions");
  });

  it("puts the caret in the composer when it has focus", () => {
    const appState = state({ thread: null });
    const { cursor } = render({ ...appState, thread: null }, 120, 34);
    expect(cursor).not.toBeNull();
    expect(cursor?.row).toBeGreaterThan(12);
  });

  it("hides the caret while a modal is open", () => {
    const appState: AppState = { ...state(), modal: { kind: "help", offset: 0 } };
    expect(render(appState, 120, 30).cursor).toBeNull();
  });

  it("draws a permission block when a request waits for an answer", () => {
    const appState = state({ requests: [approval] });
    const body = text(appState, 120, 30);
    expect(body).toContain("Run the test suite");
    expect(body).toContain("Allow once");
    expect(body).toContain("pnpm test --filter core");
    expect(body).toContain("⚠");
  });

  it("warns in the permission block when the command runs outside the thread's folder", () => {
    const own = { ...thread(), scratchDir: "C:\\work" };
    const asks = (cwd: string): AppState =>
      state({
        thread: {
          thread: own,
          runs: [],
          items: [],
          requests: [{ ...approval, request: { ...approval.request, cwd } as RuntimeRequest }],
          hasOlder: false,
        },
      });
    expect(text(asks("C:\\other"), 120, 30)).toContain("Runs in C:\\other, outside this project");
    const inside = text(asks("C:\\work\\apps"), 120, 30);
    expect(inside).toContain("Runs in C:\\work\\apps");
    expect(inside).not.toContain("outside this project");
  });

  it("centres a modal over the screen", () => {
    const appState: AppState = { ...state(), modal: { kind: "help", offset: 0 } };
    const rows = render(appState, 120, 30).frame.rows.map((row) => stripAnsi(row));
    expect(rows.join("\n")).toContain("Help");
    expect(rows[0]).not.toContain("Help");
  });

  it("welcomes an empty workspace with the logo, folder and boxed prompt", () => {
    const empty = { ...createAppState({ serverUrl: "http://127.0.0.1:4317" }) };
    const body = text(empty, 100, 30);
    expect(body).toContain("Uriel");
    expect(body).toContain("Ask anything");
    expect(body).toContain("/help");
  });

  it("keeps every row inside the width even with a narrow screen", () => {
    const { frame } = render(state({ requests: [approval] }), 44, 14);
    expect(frame.rows).toHaveLength(14);
    for (const row of frame.rows) expect(visibleWidth(row)).toBe(44);
  });

  it("fits every row to the terminal at every size, on every kind of screen", () => {
    const colour = createTheme({ noColor: false, env: {} });
    const home = createAppState({ serverUrl: "" });
    const screens: AppState[] = [
      home,
      { ...home, draft: insertText(createTextInput(), "/") },
      state({ requests: [approval] }),
      { ...state(), modal: { kind: "palette", query: createTextInput(), index: 9 } },
    ];
    for (const [width, height] of [
      [24, 10],
      [30, 12],
      [40, 20],
      [80, 24],
      [110, 34],
      [150, 50],
      [220, 60],
    ] as const) {
      for (const screen of screens) {
        const { frame } = renderLayout({ width, height, theme: colour, now: 0, state: screen });
        expect(frame.rows).toHaveLength(height);
        for (const row of frame.rows) expect(visibleWidth(row)).toBe(width);
      }
    }
  });

  it("uses plain ASCII throughout when the terminal needs it", () => {
    const ascii = createTheme({ noColor: true, ascii: true, env: {} });
    for (const screen of [
      createAppState({ serverUrl: "" }),
      state({ requests: [approval] }),
      { ...state(), modal: { kind: "palette", query: createTextInput(), index: 0 } } as AppState,
    ]) {
      const { frame } = renderLayout({
        width: 130,
        height: 34,
        theme: ascii,
        now: 0,
        state: screen,
      });
      expect(frame.rows.join("")).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("shortens the owner's home folder to ~", () => {
    expect(shortPath("C:\\Users\\me\\code", "C:\\Users\\me\\")).toBe("~\\code");
    expect(shortPath("D:\\code", "C:\\Users\\me")).toBe("D:\\code");
    expect(shortPath("D:\\code")).toBe("D:\\code");
    const { frame } = renderLayout({
      width: 110,
      height: 34,
      theme,
      now: 0,
      state: { ...createAppState({ serverUrl: "" }), launchCwd: "/home/me/code" },
      homeDir: "/home/me",
    });
    expect(frame.rows.join("\n")).toContain("~/code");
  });

  it("opens the slash menu over the art without moving the prompt", () => {
    const home = createAppState({ serverUrl: "" });
    const open = { ...home, draft: insertText(createTextInput(), "/") };
    const promptRow = (value: AppState): number =>
      render(value, 110, 34).frame.rows.findIndex((row) => row.includes("╔═"));
    expect(promptRow(open)).toBe(promptRow(home));
    expect(text(open, 110, 34)).toContain("/model");
  });

  it("keeps the conversation visible behind a dialog", () => {
    const modal = { kind: "notice", title: "Pair a phone", rows: ["code 123"] } as const;
    const body = text({ ...state(), modal }, 120, 30);
    expect(body).toContain("Pair a phone");
    expect(body).toContain("Refactor the parser");
  });
});
