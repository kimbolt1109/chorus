import type { ThreadItem, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { describeWork, groupHeading, groupWork, isLive } from "./workGroups.js";

const theme = createTheme({ noColor: false, ascii: false });

function step(id: string, item: object): ThreadItem {
  return { runId: "r1", item: { id, status: "completed", ...item } } as unknown as ThreadItem;
}
const command = (id: string, extra: object = {}) =>
  step(id, { type: "command", command: "ls", exitCode: 0, outputTruncated: false, ...extra });
const tool = (id: string, kind: string) =>
  step(id, { type: "tool_call", kind, toolName: "T", title: "t" });
const thought = (id: string) => step(id, { type: "reasoning", text: "hm", streaming: false });
const message = (id: string, text: string) =>
  step(id, { type: "assistant_message", text, streaming: false });

const shape = (entries: ThreadItem[]): (string | string[])[] =>
  groupWork(entries).map((block) =>
    block.kind === "group" ? block.entries.map((entry) => entry.item.id) : block.entry.item.id,
  );
const items = (entries: ThreadItem[]): TurnItem[] => entries.map((entry) => entry.item);

describe("groupWork", () => {
  it("joins the steps between two messages", () => {
    expect(
      shape([thought("a"), message("m", "hi"), command("b"), tool("c", "read"), message("n", "x")]),
    ).toEqual([["a"], "m", ["b", "c"], "n"]);
  });

  it("keeps errors, to-dos and open requests out of a group", () => {
    const error = step("e", { type: "error", status: "failed", failure: {} });
    const todo = step("t", { type: "todo_list", entries: [] });
    const request = step("q", { type: "request", status: "pending", requestId: "q" });
    expect(shape([command("a"), error, command("b"), todo, command("c"), request])).toEqual([
      ["a"],
      "e",
      ["b"],
      "t",
      ["c"],
      "q",
    ]);
  });

  it("does not split work at an answered request or an empty message", () => {
    const answered = step("q", { type: "request", requestId: "q" });
    expect(shape([command("a"), answered, command("b"), message("m", " "), command("c")])).toEqual([
      ["a", "q", "b", "c"],
    ]);
  });

  it("keeps its id while steps are added", () => {
    const [before] = groupWork([command("a")]);
    const [after] = groupWork([command("a"), command("b")]);
    expect(before).toMatchObject({ id: "work:a" });
    expect(after).toMatchObject({ id: "work:a" });
  });
});

describe("describeWork", () => {
  it("counts each kind, with every changed file as an edit", () => {
    const edits = step("f", {
      type: "file_change",
      changes: [
        { path: "a", kind: "modify" },
        { path: "b", kind: "modify" },
      ],
    });
    expect(
      describeWork(
        items([
          command("a"),
          edits,
          tool("r", "read"),
          tool("s", "search"),
          tool("w", "web_search"),
          tool("m", "mcp"),
          thought("t"),
        ]),
      ),
    ).toBe("1 command, 2 edits, 1 read, 2 searches, 1 tool, 1 thought");
  });

  it("leaves out steps that are still running", () => {
    const running = command("a", { status: "running" });
    expect(isLive(running.item)).toBe(true);
    expect(describeWork(items([running]))).toBe("");
  });
});

describe("groupHeading", () => {
  const heading = (entries: ThreadItem[], open: boolean): string | null => {
    const text = groupHeading({ kind: "group", id: "g", entries }, open, theme);
    return text === null ? null : stripAnsi(text);
  };

  it("marks closed with + and open with −", () => {
    expect(heading([thought("a"), thought("b"), thought("c")], false)).toBe("+ 3 thoughts");
    expect(heading([thought("a")], true)).toBe("− 1 thought");
  });

  it("says when a step failed", () => {
    expect(heading([command("a"), command("b", { exitCode: 1 })], false)).toBe(
      "+ 2 commands, 1 failed",
    );
  });

  it("is absent until a step has finished", () => {
    expect(heading([command("a", { status: "running" })], false)).toBeNull();
  });
});
