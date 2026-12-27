import type { TeamMessage } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { aProject, aTeamMessage, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

import { TeamBridge, type TeamAgentBinding } from "./teamBridge.js";
import { INBOX_CHARS } from "./teamInbox.js";
import { TEAM_TOOLS_INSTRUCTIONS } from "./teamTools.js";

const RUN = "run-1";
const NOW = "2026-12-27T10:00:00.000Z";

/** A run of three tasks: a and b have a worker each, c waits. */
function setUp() {
  const rig = createStreamRig();
  const team = (taskId: string | null, role: "worker" | "conductor") => ({
    runId: RUN,
    taskId,
    role,
  });
  const planned = (id: string) => ({ ...aTeamTask().planned, id, title: `Title of ${id}` });
  rig.unitOfWork.run((tx) => {
    tx.putProject(aProject());
    tx.putTeamRun(aTeamRun({ id: RUN, status: "running", conductorThreadId: "th-lead" }));
    tx.putThread(
      aThread({ id: "th-lead", title: "Conductor: Ship", team: team(null, "conductor") }),
    );
    for (const id of ["a", "b"]) {
      const threadId = `th-${id}`;
      tx.putThread(aThread({ id: threadId, title: `Worker: ${id}`, team: team(id, "worker") }));
      tx.putTeamTask(
        aTeamTask({
          runId: RUN,
          id,
          planned: planned(id),
          status: "running",
          activeThreadId: threadId,
          workerThreadIds: [threadId],
        }),
      );
    }
    tx.putTeamTask(aTeamTask({ runId: RUN, id: "c", planned: planned("c") }));
  });
  const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork, clock: () => NOW });
  const bind = (id: string): TeamAgentBinding => ({
    runId: RUN,
    taskId: id,
    threadId: `th-${id}`,
    role: "worker",
    label: `Worker: ${id}`,
  });
  const [a, b] = [bridge.mintToken(bind("a")), bridge.mintToken(bind("b"))];
  const call = async (token: string, tool: string, args: unknown = {}) => {
    const { content, isError } = await bridge.handleToolCall(token, tool, args);
    return { text: content[0]!.text, isError: isError === true };
  };
  const store = (message: Partial<TeamMessage>) =>
    rig.unitOfWork.run((tx) =>
      tx.putTeamMessage(aTeamMessage({ runId: RUN, at: NOW, ...message })),
    );
  const messages = () => rig.store.listTeamMessages(RUN, { limit: 500 });
  return { rig, bridge, a, b, call, store, messages };
}

describe("who a team message can be sent to", () => {
  it.each([
    ["b", "th-b"],
    ["Worker: b", "th-b"],
    ["worker: B", "th-b"],
    ["th-b", "th-b"],
    ["conductor", "th-lead"],
    ["all", "all"],
    ["user", "user"],
  ])("is %s", async (to, stored) => {
    const { a, call, messages } = setUp();
    expect((await call(a, "team_post", { to, text: "The port is 4317" })).isError).toBe(false);
    expect(messages().map((message) => message.to)).toEqual([stored]);
  });

  it.each(["worker-b", "everyone", "thread-other"])(
    "is not %s, and the answer names who it can be",
    async (to) => {
      const { a, call, messages } = setUp();
      const { text, isError } = await call(a, "team_post", { to, text: "Hello" });
      expect(isError).toBe(true);
      expect(text).toContain(`"${to}"`);
      expect(text).toContain('all, user, conductor, a ("Worker: a"), b ("Worker: b")');
      expect(messages()).toEqual([]);
    },
  );

  it("is not a task nobody works on yet", async () => {
    const { a, call } = setUp();
    const { text, isError } = await call(a, "team_post", { to: "c", text: "Hello" });
    expect(isError).toBe(true);
    expect(text).toMatch(/^Task "c" has no agent now\./);
  });

  it("holds for questions too, which go to an agent and not to everyone", async () => {
    const { a, bridge, call } = setUp();
    const handler = vi.fn(async () => "4317");
    bridge.registerRunAskHandler(RUN, handler);
    expect(await call(a, "ask_agent", { to: "b", question: "Which port?" })).toEqual({
      text: "4317",
      isError: false,
    });
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ targetThreadId: "th-b" }));
    for (const to of ["all", "user", "nobody", "a"]) {
      expect((await call(a, "ask_agent", { to, question: "Which port?" })).isError).toBe(true);
    }
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("team_inbox", () => {
  it("shows what is new once, in short lines, and nothing of what the reader sent", async () => {
    const { a, b, call } = setUp();
    await call(a, "team_post", { to: "b", text: "The port is 4317" });
    await call(b, "report_status", { message: "Half done" });

    const first = await call(b, "team_inbox");
    expect(first.text).toBe("- just now, Worker: a to you: The port is 4317");
    const second = await call(b, "team_inbox");
    expect(second).toEqual({ text: "No new messages.", isError: false });

    await call(a, "team_post", { to: "all", text: "Done" });
    expect((await call(b, "team_inbox")).text).toBe("- just now, Worker: a to all: Done");
    const history = (await call(b, "team_inbox", { all: true })).text.split("\n");
    expect(history).toHaveLength(3);
    expect(history[1]).toBe("- just now, you to all: Half done");
  });

  it("never exceeds its cap, and counts what it leaves out", async () => {
    const { b, call, store } = setUp();
    const from = { role: "worker" as const, label: "Worker: a", threadId: "th-a" };
    for (let at = 0; at < 104; at += 1) {
      store({ id: `m${at}`, from, to: "all", text: `${at} ${"x".repeat(19_000)}` });
    }
    const { text } = await call(b, "team_inbox");
    expect(text.length).toBeLessThanOrEqual(INBOX_CHARS);
    expect(text).toMatch(/^\(84 older left out; all: true shows more\)\n/);
    expect(text).toContain(": 103 xxx");
    expect(text).toContain("more characters left out");
    for (const args of [{ all: true }, { all: true, limit: 50 }]) {
      const history = await call(b, "team_inbox", args);
      expect(history.text.length).toBeLessThanOrEqual(INBOX_CHARS);
    }
    expect((await call(b, "team_inbox")).text.length).toBeLessThan(100);
  });

  it("does not repeat an answer the reader was already given", async () => {
    const { a, bridge, call } = setUp();
    bridge.registerRunAskHandler(RUN, async () => "4317");
    await call(a, "ask_agent", { to: "b", question: "Which port?" });
    expect((await call(a, "team_inbox")).text).toBe("No new messages.");
  });

  it("counts the owner's message as given when it is read whole, and only then", async () => {
    const { b, call, store, messages } = setUp();
    const from = { role: "user" as const, label: "User", threadId: null };
    store({ id: "given", from, to: "all", text: "Old news", deliveredTo: ["th-b"] });
    store({ id: "short", from, to: "th-b", text: "Use tabs", deliveredTo: ["th-a"] });
    store({ id: "long", from, to: "all", text: "y".repeat(19_000), deliveredTo: [] });
    store({ id: "last", from, to: "all", text: "And no emojis", deliveredTo: [] });

    const { text } = await call(b, "team_inbox");
    expect(text).not.toContain("Old news");
    expect(text).toContain("- just now, the owner to you: Use tabs");
    expect(text).toContain("And no emojis");
    // The long one was cut, so the next prompt has to bring it, and what follows it, in full.
    expect(messages().map(({ id, deliveredTo }) => [id, deliveredTo])).toEqual([
      ["given", ["th-b"]],
      ["short", ["th-a", "th-b"]],
      ["long", []],
      ["last", []],
    ]);
  });

  it("refuses an argument it does not know", async () => {
    const { a, call } = setUp();
    const { text, isError } = await call(a, "team_inbox", { since: "yesterday" });
    expect(isError).toBe(true);
    expect(text).toContain("since");
    expect((await call(a, "team_post", { to: "b", text: "x", urgent: true })).isError).toBe(true);
    expect((await call(a, "team_status", { task: "a" })).isError).toBe(true);
  });
});

describe("the tool list", () => {
  it("is loaded into every agent's first request, and stays small", () => {
    const { bridge, a } = setUp();
    const tools = bridge.listTools(a);
    expect(tools.every((tool) => tool._meta?.["anthropic/alwaysLoad"] === true)).toBe(true);
    const size = JSON.stringify(tools).length;
    expect(size + TEAM_TOOLS_INSTRUCTIONS.length).toBeLessThan(4_000);
  });
});

describe("team_status", () => {
  it("gives one line per task: id, title, status, agent and files", async () => {
    const { rig, a, call, messages } = setUp();
    rig.unitOfWork.run((tx) => {
      const [task] = tx.listTeamTasks(RUN).filter(({ id }) => id === "b");
      const files = ["x.ts", "y.ts"].map((path) => ({ path, added: 1, removed: 0 }));
      const changed = { files, total: 9, added: 9, removed: 0 };
      tx.putTeamTask({ ...task!, status: "merged", changed });
    });
    const { text, isError } = await call(a, "team_status");
    expect(isError).toBe(false);
    expect(text.split("\n")).toEqual([
      'The run is running. You are "Worker: a", on task a.',
      '- a (Title of a): running, "Worker: a"',
      '- b (Title of b): merged, "Worker: b". Files: x.ts, y.ts and 7 more',
      "- c (Title of c): pending",
    ]);
    expect(messages()).toEqual([]);
  });
});
