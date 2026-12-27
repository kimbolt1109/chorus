import type { Run, ThreadItem, ThreadSnapshot } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { findInTranscript } from "@/app/find.js";
import { stripAnsi } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { withOwnMessage } from "./ownMessage.js";
import { layoutTranscript } from "./transcript.js";

function run(id: string, text: string, change: Partial<Run> = {}): Run {
  return {
    id,
    ordinal: Number(id.slice(1)),
    status: "completed",
    input: { text, attachments: [] },
    model: { model: "m" },
    mode: "ask",
    tokens: null,
    startedAt: null,
    endedAt: null,
    ...change,
  } as Run;
}

const answer = (runId: string, text: string): ThreadItem => ({
  runId,
  item: {
    id: `${runId}-a`,
    type: "assistant_message",
    status: "completed",
    text,
    streaming: false,
  },
});
const said = (runId: string, id: string, text: string): ThreadItem => ({
  runId,
  item: { id, type: "user_message", status: "completed", text, attachments: [] },
});

describe("withOwnMessage", () => {
  it("puts the owner's message first when the provider sent none back", () => {
    const file = { id: "f", kind: "file", name: "a.md", mime: "", path: "", bytes: 1 } as const;
    const asked = run("r1", "add a test", { input: { text: "add a test", attachments: [file] } });
    const [first, ...rest] = withOwnMessage(asked, [answer("r1", "done")]);
    expect(first).toEqual({
      runId: "r1",
      item: {
        id: "r1:input",
        type: "user_message",
        status: "completed",
        text: "add a test",
        attachments: [file],
      },
    });
    expect(rest).toEqual([answer("r1", "done")]);
  });

  it("gives the same item every time, so a finished turn is drawn once", () => {
    const asked = run("r1", "add a test");
    expect(withOwnMessage(asked, [])[0]?.item).toBe(withOwnMessage(asked, [])[0]?.item);
  });

  it.each([
    ["the server stored it", said("r1", "r1:input", "add a test")],
    ["the provider repeated it", said("r1", "u7", " add a test\n")],
  ])("adds nothing when %s", (_label, stored) => {
    const items = [stored, answer("r1", "done")];
    expect(withOwnMessage(run("r1", "add a test"), items)).toEqual(items);
  });

  it("keeps a message sent during the turn beside the one that began it", () => {
    const items = [answer("r1", "on it"), said("r1", "u2", "use vitest")];
    const texts = withOwnMessage(run("r1", "add a test"), items).map(({ item }) =>
      "text" in item ? item.text : "",
    );
    expect(texts).toEqual(["add a test", "on it", "use vitest"]);
  });

  it("adds nothing for an empty input or a message that still waits in the queue", () => {
    expect(withOwnMessage(run("r1", "  "), [])).toEqual([]);
    expect(withOwnMessage(run("r1", "later", { status: "queued" }), [])).toEqual([]);
  });
});

describe("the owner's messages in a thread whose provider sends none back", () => {
  const snapshot = {
    thread: {},
    runs: [run("r1", "first question"), run("r2", "second question", { status: "failed" })],
    items: [answer("r1", "first answer")],
    requests: [],
    hasOlder: false,
  } as unknown as ThreadSnapshot;

  it("shows each above its turn, also when the turn brought nothing", () => {
    const { lines, itemRows } = layoutTranscript(snapshot, {
      width: 60,
      theme: createTheme({ noColor: true }),
      now: 0,
    });
    const rows = lines.map(stripAnsi);
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    expect(at("first question")).toBe(itemRows.get("r1:input"));
    expect(at("first question")).toBeLessThan(at("first answer"));
    expect(at("first answer")).toBeLessThan(at("second question"));
  });

  it("finds them by search", () => {
    expect(findInTranscript(snapshot, "question")).toEqual([
      { label: "user_message", text: "second question", itemId: "r2:input" },
      { label: "user_message", text: "first question", itemId: "r1:input" },
    ]);
  });
});
