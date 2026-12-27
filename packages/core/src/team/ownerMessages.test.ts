import { describe, expect, it } from "vitest";

import {
  ownerInterjection,
  unreadOwnerMessages,
  withOwnerMessages,
  type OwnerMessageReader,
} from "./ownerMessages.js";
import { introduceBlockFormat } from "./promptBlocks.js";
import { TeamMessageSchema, type TeamMessage } from "./teamModel.js";

let count = 0;

function said(text: string, overrides: Partial<TeamMessage> = {}): TeamMessage {
  count += 1;
  return TeamMessageSchema.parse({
    id: `m${count}`,
    runId: "run-1",
    from: { role: "user", label: "User", threadId: null },
    to: "all",
    text,
    at: "2026-12-27T10:00:00.000Z",
    deliveredTo: [],
    ...overrides,
  });
}

const WORKER_A: OwnerMessageReader = { threadId: "th-a", taskId: "a" };
const REVIEWER_A: OwnerMessageReader = { threadId: "th-ra", taskId: "a" };
const WORKER_B: OwnerMessageReader = { threadId: "th-b", taskId: "b" };
const CONDUCTOR: OwnerMessageReader = { threadId: "th-c", taskId: null };

const targetOf = (threadId: string) =>
  threadId === "th-a"
    ? { taskId: "a", label: "Worker: A" }
    : threadId === "th-c"
      ? { taskId: null, label: "Conductor" }
      : null;

const textFor = (messages: TeamMessage[], reader: OwnerMessageReader) =>
  unreadOwnerMessages(messages, reader, targetOf)?.text ?? null;

describe("unreadOwnerMessages", () => {
  it("gives a message to everyone to every agent, once", () => {
    const messages = [said("Use tabs")];
    for (const reader of [WORKER_A, REVIEWER_A, WORKER_B, CONDUCTOR]) {
      expect(textFor(messages, reader)).toContain("Use tabs");
    }
    const read = [{ ...messages[0]!, deliveredTo: ["th-a"] }];
    expect(textFor(read, WORKER_A)).toBeNull();
    expect(textFor(read, WORKER_B)).toContain("Use tabs");
  });

  it("gives a message for one agent to that agent and to those who work on its task", () => {
    const messages = [said("Keep the old name", { to: "th-a" })];
    expect(textFor(messages, WORKER_A)).toBe("To you:\nKeep the old name");
    expect(textFor(messages, REVIEWER_A)).toBe('To "Worker: A", on this task:\nKeep the old name');
    expect(textFor(messages, WORKER_B)).toBeNull();
    expect(textFor(messages, CONDUCTOR)).toBeNull();
  });

  it("does not give what was said to the conductor to the agents of any task", () => {
    const messages = [said("Mention the risk", { to: "th-c" })];
    expect(textFor(messages, CONDUCTOR)).toContain("Mention the risk");
    expect(textFor(messages, WORKER_A)).toBeNull();
  });

  it("leaves out notes, gate feedback and what agents say", () => {
    const messages = [
      said("a note to self", { to: "user", deliveredTo: undefined }),
      said("Plan feedback: smaller", { deliveredTo: undefined }),
      said("done", {
        from: { role: "worker", label: "W", threadId: "th-b" },
        deliveredTo: undefined,
      }),
    ];
    expect(textFor(messages, WORKER_A)).toBeNull();
  });

  it("keeps the order in which things were said", () => {
    const messages = [said("first"), said("second", { to: "th-a" }), said("third")];
    expect(textFor(messages, WORKER_A)).toBe(
      "To everyone:\nfirst\n\nTo you:\nsecond\n\nTo everyone:\nthird",
    );
  });

  it.each([
    [4_500, 1_700],
    [5_900, 200],
    [3_001, 3_000],
    [5_900, 5_900],
  ])("says something of both when %i and %i characters are too much together", (first, second) => {
    const messages = [said(`A${"a".repeat(first - 1)}`), said(`B${"b".repeat(second - 1)}`)];
    const unread = unreadOwnerMessages(messages, WORKER_A, targetOf)!;
    expect(unread.quoted).toEqual(messages.map(({ id }) => id));
    expect(unread.text).toMatch(
      /To everyone:\nA[\s\S]*more characters left out\)\n\nTo everyone:\nB/,
    );
    expect(unread.text.match(/[ab]/gi)!.length).toBeGreaterThan(5_900);
    expect(unread.text.length).toBeLessThan(6_200);
  });

  it("quotes the twenty newest, and never brings the older ones up later", () => {
    const messages = Array.from({ length: 25 }, (_, i) => said(`${i}:${"x".repeat(1_900)}`));
    const unread = unreadOwnerMessages(messages, WORKER_A, targetOf)!;
    expect(unread.quoted).toEqual(messages.slice(5).map(({ id }) => id));
    expect(unread.text).toMatch(/^\(5 earlier left out\)\n\nTo everyone:\n5:xxx/);
    expect(unread.text.length).toBeLessThan(8_000);
    const after = messages.map((message) =>
      unread.quoted.includes(message.id) ? { ...message, deliveredTo: ["th-a"] } : message,
    );
    expect(textFor(after, WORKER_A)).toBeNull();
    expect(textFor([...after, said("new")], WORKER_A)).toBe("To everyone:\nnew");
  });

  it("still gives an earlier message to an agent that was only given a later one", () => {
    const messages = [said("first"), said("second", { deliveredTo: ["th-a"] })];
    expect(textFor(messages, WORKER_A)).toBe("To everyone:\nfirst");
  });

  it("cuts one message that is too long on its own, and says so", () => {
    const text = textFor([said("y".repeat(20_000))], WORKER_A)!;
    expect(text.length).toBeLessThan(6_200);
    expect(text).toContain("(14000 more characters left out)");
  });
});

describe("the owner's messages in a prompt", () => {
  const unread = { text: "To everyone:\nUse tabs", quoted: ["m1"] };

  it("stand ahead of the reply format, so that the format is still the last thing asked", () => {
    const prompt = `Do the task.\n\n${introduceBlockFormat("chorus-result")}\n\nexample`;
    const text = withOwnerMessages(prompt, unread);
    expect(text.indexOf("Use tabs")).toBeGreaterThan(text.indexOf("Do the task."));
    expect(text.indexOf("Use tabs")).toBeLessThan(text.indexOf("Finish your reply"));
    expect(text.endsWith("example")).toBe(true);
  });

  it("stand at the end of a prompt that asks for no block", () => {
    expect(withOwnerMessages("Fix the check.", unread).endsWith("To everyone:\nUse tabs")).toBe(
      true,
    );
  });

  it("say that they win over the plan, also in the middle of a turn", () => {
    for (const text of [withOwnerMessages("Do it.", unread), ownerInterjection(unread)]) {
      expect(text).toContain("the owner's word wins");
    }
  });
});
