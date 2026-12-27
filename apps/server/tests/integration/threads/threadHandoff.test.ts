import type { Run, Thread, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { withThreadHandoff } from "@/domain/threads/threadHandoff.js";
import { aProject, aRun, aThread } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

/** The room the handoff gives the carried messages, in characters of their JSON. */
const BUDGET = 16_000;
const CURRENT = "And now?";

interface Turn {
  user: string;
  reply?: string;
  status?: Run["status"];
  startedAt?: null;
  failure?: string;
  /** A provider-native subagent's text, which the handoff never carries. */
  subagent?: string;
}

interface Carried {
  role: "user" | "assistant";
  text: string;
  note?: string;
}

function said(id: string, text: string, parentItemId?: string): TurnItem {
  const item = { type: "assistant_message", id, text, streaming: false, status: "completed" };
  return { ...item, ...(parentItemId === undefined ? {} : { parentItemId }) } as TurnItem;
}

/** What a fresh session is told before the next message of a thread with these turns. */
function handoffAfter(
  turns: readonly Turn[],
  overrides: Partial<Thread> = {},
): { text: string; carried: Carried[] } {
  const { store, unitOfWork } = createStreamRig();
  const thread = aThread(overrides);
  unitOfWork.run((tx) => {
    tx.putProject(aProject());
    tx.putThread(thread);
    turns.forEach((turn, index) => {
      const run = aRun({
        id: `run-${index + 1}`,
        ordinal: index + 1,
        status: turn.status ?? "completed",
        input: { text: turn.user, attachments: [] },
        ...(turn.startedAt === null ? { startedAt: null } : {}),
        ...(turn.failure === undefined
          ? {}
          : {
              failure: {
                class: "provider_error",
                message: turn.failure,
                retryable: false,
              } as const,
            }),
      });
      tx.putRun(run);
      if (turn.reply !== undefined) tx.putItem(thread.id, run.id, said("reply", turn.reply));
      if (turn.subagent !== undefined) {
        tx.putItem(thread.id, run.id, said("sub", turn.subagent, "agent-1"));
      }
    });
  });
  const input = { text: CURRENT, attachments: [] };
  const { text } = withThreadHandoff(store, thread, "run-now", input);
  const json = text === CURRENT ? "[]" : text.split("\n\n")[1]!;
  return { text, carried: JSON.parse(json) as Carried[] };
}

const userTexts = (carried: readonly Carried[]) =>
  carried.filter(({ role }) => role === "user").map(({ text }) => text);

const sizeOf = (carried: readonly Carried[]) =>
  carried.reduce((total, message) => total + JSON.stringify(message).length + 2, 0);

const FIRST = "Build the sync engine. Never change the schema of queue.db.";

/** A thread of `count` turns whose first one states the task. */
function longThread(count: number, user: (n: number) => string, reply: (n: number) => string) {
  return Array.from({ length: count }, (_, i): Turn => {
    const n = i + 1;
    return { user: n === 1 ? FIRST : user(n), reply: reply(n) };
  });
}

describe("handing a long thread to a fresh session", () => {
  it("still holds the first request after forty turns", () => {
    const { carried, text } = handoffAfter(
      longThread(
        40,
        (n) => `step ${n} please`,
        (n) => `done ${n} ${"x".repeat(2_000)}`,
      ),
    );

    expect(text.startsWith("Messages from this Uriel thread are")).toBe(true);
    expect(carried[0]).toEqual({ role: "user", text: FIRST });
    expect(carried.at(-1)!.text).toMatch(/^done 40 /);
    expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
    expect(text.endsWith(`Current user message follows.\n\n${CURRENT}`)).toBe(true);
  });

  it("gives the user's messages their room before it fills the rest with replies", () => {
    const { carried, text } = handoffAfter(
      longThread(
        40,
        (n) => `request ${n}`,
        (n) => `done ${n} ${"x".repeat(3_000)}`,
      ),
    );

    const expected = [FIRST, ...Array.from({ length: 39 }, (_, i) => `request ${i + 2}`)];
    expect(userTexts(carried)).toEqual(expected);
    const replies = carried.filter(({ role }) => role === "assistant");
    expect(replies.map((reply) => reply.text.split(" ")[1])).toEqual(["37", "38", "39", "40"]);
    // Still oldest first, so each reply follows the request it answered.
    expect(carried.at(-2)).toEqual({ role: "user", text: "request 40" });
    expect(text).toContain("Some messages are left out");
  });

  it("keeps the last reply even when the user's messages could take all the room", () => {
    const { carried } = handoffAfter(
      longThread(
        40,
        (n) => `request ${n} ${"y".repeat(1_000)}`,
        (n) => `done ${n}`,
      ),
    );

    expect(carried[0]!.text).toBe(FIRST);
    expect(carried.at(-1)).toEqual({ role: "assistant", text: "done 40" });
    expect(carried.at(-2)!.text).toMatch(/^request 40 /);
    expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
  });

  it("carries the last reply beside a long first request and a long newest message", () => {
    const { carried } = handoffAfter([
      { user: `${FIRST} ${"a".repeat(9_000)}`, reply: "noted" },
      { user: "please keep port 3000", reply: "ok, port 3000" },
      { user: `request ${"b".repeat(4_000)}`, reply: `answer ${"c".repeat(4_000)}` },
    ]);

    expect(carried[0]!.text.startsWith(FIRST)).toBe(true);
    expect(userTexts(carried)).toContain("please keep port 3000");
    expect(carried.slice(-2).map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(carried.at(-1)!.text.endsWith("ccc")).toBe(true);
    expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
  });

  it.each([
    ["fits whole", '{"a": 1},\n'],
    ["has to be cut", '"a",\n'],
  ])(
    "keeps the user's later messages when the newest one grows in JSON and the first request %s",
    (_first, line) => {
      const reply = "r".repeat(900);
      const { carried } = handoffAfter([
        { user: `${FIRST} ${line.repeat(9_000 / line.length)}`, reply },
        { user: "Never touch queue.db", reply },
        { user: "Use pnpm only", reply },
        { user: `log ${'\\"'.repeat(2_100)} end of log`, reply },
      ]);
      const users = userTexts(carried);

      expect(users.slice(1, 3)).toEqual(["Never touch queue.db", "Use pnpm only"]);
      expect(users[3]!.endsWith("end of log")).toBe(true);
      expect(carried.at(-1)).toEqual({ role: "assistant", text: reply });
      expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
    },
  );

  it("carries the newest message whole when there is room, however long its JSON", () => {
    const newest = `log ${"x\n".repeat(1_900)}`;
    const { carried } = handoffAfter([
      { user: FIRST, reply: "ok" },
      { user: newest, reply: "read it" },
    ]);

    expect(userTexts(carried)).toEqual([FIRST, newest]);
  });

  it("keeps both ends of a first request too long to carry whole", () => {
    const first = `OPENING RULE. ${"x".repeat(40_000)} CLOSING RULE.`;
    const { carried } = handoffAfter([{ user: first, reply: "ok" }]);

    expect(carried[0]!.text.startsWith("OPENING RULE.")).toBe(true);
    expect(carried[0]!.text.endsWith("CLOSING RULE.")).toBe(true);
    expect(carried[1]).toEqual({ role: "assistant", text: "ok" });
    expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
  });

  it("fits a first request whose JSON is far longer than its text", () => {
    const { carried } = handoffAfter([{ user: "\u0001".repeat(10_000), reply: "ok" }]);

    expect(carried.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(sizeOf(carried)).toBeLessThanOrEqual(BUDGET);
  });

  it("carries a short thread whole, without saying anything was left out", () => {
    const { carried, text } = handoffAfter([
      { user: "one", reply: "first answer" },
      { user: "two", reply: "second answer" },
    ]);

    expect(carried.map((message) => message.text)).toEqual([
      "one",
      "first answer",
      "two",
      "second answer",
    ]);
    expect(text).not.toContain("left out");
  });

  it("leaves out turns that never ran and what subagents said", () => {
    const { carried } = handoffAfter([
      { user: "failed before it started", status: "failed", startedAt: null },
      { user: "cancelled before it started", status: "interrupted", startedAt: null },
      { user: "stopped midway", status: "interrupted", reply: "partial" },
      { user: "done", reply: "answer", subagent: "inner notes" },
    ]);

    expect(carried.map((message) => message.text)).toEqual([
      "stopped midway",
      "partial",
      "done",
      "answer",
    ]);
  });

  it("passes the message through when there is nothing to hand off", () => {
    expect(handoffAfter([]).text).toBe(CURRENT);
    const neverRan: Turn = { user: "failed", status: "failed", startedAt: null };
    expect(handoffAfter([neverRan]).text).toBe(CURRENT);
  });

  it("carries a turn that ran and failed, with why it ended", () => {
    const { carried } = handoffAfter([
      { user: "build it", reply: "half done", status: "failed", failure: "Usage limit reached" },
      { user: "stop here", reply: "partial", status: "interrupted" },
    ]);

    expect(carried).toEqual([
      {
        role: "user",
        text: "build it",
        note: expect.stringContaining("ended early: Usage limit reached") as string,
      },
      { role: "assistant", text: "half done" },
      { role: "user", text: "stop here", note: expect.stringContaining("stopped") as string },
      { role: "assistant", text: "partial" },
    ]);
  });

  it("keeps the reason of a failure short and on one line", () => {
    const { carried } = handoffAfter([
      { user: "build it", status: "failed", failure: `boom\n\n${"x".repeat(4_000)}` },
    ]);

    expect(carried[0]!.note).toContain("boom xxx");
    expect(carried[0]!.note!.length).toBeLessThan(400);
  });

  it("asks once for a request that was sent again after it failed", () => {
    const attempt = { user: "build it", status: "failed" as const, failure: "Usage limit reached" };
    const { carried } = handoffAfter([
      { user: FIRST, reply: "ok" },
      { ...attempt, reply: "first try" },
      attempt,
      { user: "build it", reply: "done" },
      { user: "thanks" },
    ]);

    expect(carried).toEqual([
      { role: "user", text: FIRST },
      { role: "assistant", text: "ok" },
      { role: "user", text: "build it" },
      { role: "assistant", text: "first try" },
      { role: "assistant", text: "done" },
      { role: "user", text: "thanks" },
    ]);
  });

  it("keeps an answer that was given again after the turn it began had finished", () => {
    const { carried, text } = handoffAfter([
      { user: "clean up the project", reply: "Shall I start with the unused files?" },
      { user: "yes", reply: "Those are gone. Shall I also drop the old invoices table?" },
      { user: "yes", status: "failed", failure: "Usage limit reached" },
    ]);

    expect(carried.slice(2)).toEqual([
      { role: "user", text: "yes" },
      { role: "assistant", text: "Those are gone. Shall I also drop the old invoices table?" },
      { role: "user", text: "yes", note: expect.stringContaining("Usage limit") as string },
    ]);
    expect(text).toContain("The last turn ended early: Usage limit reached");
  });

  it("tells a failed turn whose files were put back from the same request sent after that", () => {
    const { carried } = handoffAfter(
      [
        { user: "add beta", status: "failed", failure: "Usage limit reached", reply: "half done" },
        { user: "add beta", reply: "done" },
      ],
      { fileRestores: [{ toOrdinal: 1, afterOrdinal: 1 }] },
    );

    expect(carried).toEqual([
      { role: "user", text: "add beta", note: expect.stringContaining("put back") as string },
      { role: "assistant", text: "half done" },
      { role: "user", text: "add beta" },
      { role: "assistant", text: "done" },
    ]);
  });
});
