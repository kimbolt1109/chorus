import type { RequestState, RuntimeRequest } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { renderApprovalDock, renderQuestionDock, type DockOptions } from "./dock.js";
import type { TranscriptOptions } from "./transcript.js";

const theme = createTheme({ noColor: true });

function options(overrides: Partial<DockOptions> = {}): DockOptions {
  const transcript: TranscriptOptions = { width: 80, theme, now: 0 };
  return {
    width: 80,
    styler: theme.styler,
    palette: theme.palette,
    glyphs: theme.glyphs,
    transcript,
    answers: {},
    questionIndex: 0,
    draft: "",
    now: Date.parse("2026-12-21T10:00:00.000Z") + 60_000,
    ...overrides,
  };
}

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

const approval: RequestState = {
  threadId: "t",
  runId: "r",
  status: "open",
  decision: null,
  resolvedAt: null,
  request: {
    kind: "approval",
    id: "req",
    subject: "command",
    title: "Run the test suite",
    detail: "pnpm test --filter core",
    options: [
      { id: "o1", label: "Allow once", kind: "allow_once" },
      { id: "o2", label: "Always allow", kind: "allow_always" },
      { id: "o3", label: "Reject", kind: "reject_once" },
    ],
    openedAt: "2026-12-21T10:00:00.000Z",
  },
};

const question: RequestState = {
  threadId: "t",
  runId: "r",
  status: "open",
  decision: null,
  resolvedAt: null,
  request: {
    kind: "question",
    id: "req-q",
    title: "Which database?",
    questions: [
      {
        id: "q1",
        prompt: "Which database should the ledger use?",
        choices: ["SQLite", "Postgres"],
        multiSelect: false,
        allowFreeText: true,
      },
    ],
    openedAt: "2026-12-21T10:00:00.000Z",
  },
};

describe("approval dock", () => {
  it("draws a raised block as wide as asked, with the title, detail and option chips", () => {
    const lines = renderApprovalDock(approval, options());
    for (const line of lines) expect(visibleWidth(line)).toBe(80);
    const text = lines.map((line) => stripAnsi(line)).join("\n");
    expect(text).toContain("⚠ Run the test suite");
    expect(text).toContain("Run a command");
    expect(text).toContain("waiting 1:00");
    expect(text).toContain("pnpm test --filter core");
    expect(text).toContain("Allow once");
    expect(text).toContain("Always allow");
    expect(text).toContain("Reject");
    expect(text).toContain("y  Allow once");
    expect(text).toContain("a  Always allow");
    expect(text).toContain("n  Reject");
    expect(text).toContain("esc deny");
    // Every row starts with the left bar that marks the permission block.
    for (const line of lines) expect(stripAnsi(line).startsWith("▌")).toBe(true);
  });

  it("starts a rewrite with what is written, not with all that goes away", () => {
    const old = Array.from({ length: 40 }, (_, index) => `-old ${index}`);
    const diff = ["@@ -1,40 +1,1 @@ Replaces the file", ...old, "+run: evil"].join("\n");
    const request: Approval = { ...(approval.request as Approval), subject: "file_change", diff };
    const text = renderApprovalDock({ ...approval, request }, options())
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(text).toContain("Replaces the file");
    expect(text).toContain("37 more removed lines");
    expect(text).toContain("+run: evil");
  });

  const covers =
    "Always allow commands that start with `npm run deploy:production`, in every project";
  const lasting: RequestState = {
    ...approval,
    request: {
      ...(approval.request as Approval),
      options: [
        { id: "o1", label: "Allow once", kind: "allow_once" },
        { id: "o2", label: covers, kind: "allow_always" },
        { id: "o3", label: "Cancel", kind: "reject_once" },
      ],
    },
  };
  const wordsOf = (lines: string[]) =>
    lines
      .map((line) => stripAnsi(line).replace("▌", ""))
      .join(" ")
      .replace(/\s+/g, " ");

  it("shows every word of what a lasting approval covers", () => {
    const lines = renderApprovalDock(lasting, options({ width: 60 }));
    for (const line of lines) expect(visibleWidth(line)).toBe(60);
    expect(wordsOf(lines)).toContain(`a ${covers} n Cancel ←→ choose`);
  });

  it("keeps every choice on a short screen and drops rows of the detail instead", () => {
    const long = { ...(lasting.request as Approval), detail: "echo one two three\n".repeat(9) };
    const lines = renderApprovalDock(
      { ...lasting, request: long },
      options({ width: 60, maxRows: 9 }),
    );
    expect(lines).toHaveLength(9);
    expect(wordsOf(lines)).toContain("Run the test suite");
    expect(wordsOf(lines)).toContain(`y Allow once a ${covers} n Cancel ←→ choose`);
  });

  it("shows where a command runs and why, and starts on the answer that is safe", () => {
    const outside = {
      ...(approval.request as Approval),
      cwd: "C:\\owners-other-folder",
      reason: "Clean\u001b[31m up?",
      leavesSandbox: true,
    };
    const words = wordsOf(
      renderApprovalDock({ ...approval, request: outside }, options({ folder: "C:\\work" })),
    );
    expect(words).toContain("Runs in C:\\owners-other-folder, outside this project");
    expect(words).toContain("Asks to run outside the sandbox");
    expect(words).toContain("Reason given: Clean up?");
    expect(words).toMatch(/n Reject +Allow once +Always allow/);
    expect(words).not.toMatch(/\by +Allow|\ba +Always/);
  });

  it("names a folder of the project without a warning", () => {
    const inside = { ...(approval.request as Approval), cwd: "C:\\work\\apps" };
    const words = wordsOf(
      renderApprovalDock({ ...approval, request: inside }, options({ folder: "C:\\work" })),
    );
    expect(words).toContain("Runs in C:\\work\\apps ");
    expect(words).not.toContain("outside");
    expect(words).toContain("y Allow once");
  });

  it("shows a proposed diff under the detail", () => {
    const withDiff: RequestState = {
      ...approval,
      request: {
        ...approval.request,
        kind: "approval",
        diff: "@@ -1 +1 @@\n-old\n+new",
      } as RequestState["request"],
    };
    const lines = renderApprovalDock(withDiff, options({ width: 100 }));
    const text = lines.map((line) => stripAnsi(line)).join("\n");
    expect(text).toContain("+new");
    expect(text).toContain("-old");
    for (const line of lines) expect(visibleWidth(line)).toBe(100);
  });
});

describe("question dock", () => {
  it("numbers the choices and shows the typed answer", () => {
    const lines = renderQuestionDock(question, options({ draft: "SQLite" }));
    const text = lines.map((line) => stripAnsi(line)).join("\n");
    expect(text).toContain("Question 1/1");
    expect(text).toContain("1)");
    expect(text).toContain("SQLite");
    expect(text).toContain("answer:");
    expect(text).toContain("[enter] send");
    for (const line of lines) expect(visibleWidth(line)).toBe(80);
  });

  it("marks what was chosen, and only the typed words where there can be one answer", () => {
    const answers = { q1: { picks: ["Postgres"], typed: "", pastes: [] } };
    const shown = (draft: string) =>
      renderQuestionDock(question, options({ answers, draft })).map(stripAnsi).join("\n");
    expect(shown("")).toContain("2) ● Postgres");
    expect(shown("DuckDB")).toContain("2) ○ Postgres");
  });

  it("says that a message in the prompt is not the answer, and which keys there are", () => {
    const text = renderQuestionDock(question, options({ draft: "Also this", isDraftMessage: true }))
      .map(stripAnsi)
      .join("\n");
    expect(text).toContain("Your message is not the answer");
    expect(text).not.toContain("answer: Also this");
    expect(text).toContain("[tab] answer first");
    expect(text).toContain("[enter] send the message");
  });

  it("says next when more questions follow", () => {
    const two: RequestState = {
      ...question,
      request: {
        ...question.request,
        kind: "question",
        questions: [
          ...(question.request.kind === "question" ? question.request.questions : []),
          {
            id: "q2",
            prompt: "And the cache?",
            choices: ["Memory"],
            multiSelect: false,
            allowFreeText: false,
          },
        ],
      } as RequestState["request"],
    };
    const text = renderQuestionDock(two, options())
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(text).toContain("[enter] next");
  });
});
