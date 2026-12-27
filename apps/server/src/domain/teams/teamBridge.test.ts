import { describe, expect, it, vi } from "vitest";

import { aProject, aTeamRun, aThread } from "@tests/support/entities.js";
import { createStreamRig, RecordingSink } from "@tests/support/streams.js";

import { TeamBridge, type TeamAgentBinding } from "./teamBridge.js";

function seedRunWithThreads() {
  const rig = createStreamRig();
  rig.unitOfWork.run((tx) => {
    tx.putProject(aProject());
    tx.putTeamRun(aTeamRun({ id: "run-1" }));
    tx.putThread(
      aThread({
        id: "thread-a",
        title: "Worker A",
        team: { runId: "run-1", taskId: "task-1", role: "worker" },
      }),
    );
    tx.putThread(
      aThread({
        id: "thread-b",
        title: "Worker B",
        team: { runId: "run-1", taskId: "task-2", role: "worker" },
      }),
    );
    tx.putThread(
      aThread({
        id: "thread-other",
        title: "Other Run Worker",
        team: { runId: "run-other", taskId: "task-9", role: "worker" },
      }),
    );
  });
  return rig;
}

const BINDING_A: TeamAgentBinding = {
  runId: "run-1",
  taskId: "task-1",
  threadId: "thread-a",
  role: "worker",
  label: "Worker A",
};

const BINDING_B: TeamAgentBinding = {
  runId: "run-1",
  taskId: "task-2",
  threadId: "thread-b",
  role: "worker",
  label: "Worker B",
};

describe("TeamBridge", () => {
  it("mints 128-bit hex tokens, validates them, and revokes by token or run", () => {
    const rig = seedRunWithThreads();
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });

    const tokenA = bridge.mintToken(BINDING_A);
    const tokenB = bridge.mintToken(BINDING_B);

    expect(tokenA).toMatch(/^[0-9a-f]{32}$/);
    expect(tokenB).toMatch(/^[0-9a-f]{32}$/);
    expect(tokenA).not.toBe(tokenB);
    expect(bridge.isValidToken(tokenA)).toBe(true);
    expect(bridge.isValidToken("deadbeef")).toBe(false);

    bridge.revokeToken(tokenA);
    expect(bridge.isValidToken(tokenA)).toBe(false);
    expect(bridge.isValidToken(tokenB)).toBe(true);

    bridge.revokeRunTokens("run-1");
    expect(bridge.isValidToken(tokenB)).toBe(false);
  });

  it("offers submit_result only to workers, who alone owe a task result", async () => {
    const rig = seedRunWithThreads();
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
    const worker = bridge.mintToken(BINDING_A);
    const reviewer = bridge.mintToken({ ...BINDING_B, role: "reviewer", label: "Reviewer R1" });
    const names = (token: string) => bridge.listTools(token).map((tool) => tool.name);

    expect(names(worker)).toEqual([
      "team_status",
      "team_post",
      "team_inbox",
      "ask_agent",
      "report_status",
      "submit_result",
    ]);
    expect(names(reviewer)).toEqual(names(worker).filter((name) => name !== "submit_result"));

    const result = { summary: "Fine", filesChanged: [], checks: [], openQuestions: [] };
    const refused = await bridge.handleToolCall(reviewer, "submit_result", result);
    expect(refused).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("chorus-verdict") }],
    });
    expect(bridge.getSubmittedResult(reviewer)).toBeNull();
    const stored = await bridge.handleToolCall(worker, "submit_result", result);
    expect(stored.content[0]?.text).toContain("chorus-result block");
  });

  it("handles team_post, report_status, and team_inbox filtering with stream events", async () => {
    const rig = seedRunWithThreads();
    const sink = new RecordingSink();
    rig.hub.subscribe("team:run-1", null, sink);
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });

    const tokenA = bridge.mintToken(BINDING_A);
    const tokenB = bridge.mintToken(BINDING_B);

    const postAll = await bridge.handleToolCall(tokenA, "team_post", {
      to: "all",
      text: "Starting API endpoint",
    });
    expect(postAll.isError).toBeUndefined();

    const postDirect = await bridge.handleToolCall(tokenA, "team_post", {
      to: "thread-b",
      text: "Check schema change",
    });
    expect(postDirect.isError).toBeUndefined();

    const postOutside = await bridge.handleToolCall(tokenA, "team_post", {
      to: "thread-other",
      text: "Not for this run",
    });
    expect(postOutside.isError).toBe(true);

    const postOwner = await bridge.handleToolCall(tokenA, "team_post", {
      to: "user",
      text: "Not for B",
    });
    expect(postOwner.isError).toBeUndefined();

    const status = await bridge.handleToolCall(tokenB, "report_status", {
      message: "Tests running",
    });
    expect(status.isError).toBeUndefined();

    const inboxB = await bridge.handleToolCall(tokenB, "team_inbox", { limit: 10, all: true });
    expect(inboxB.isError).toBeUndefined();
    expect(inboxB.content[0]?.text.split("\n")).toEqual([
      "- just now, Worker A to all: Starting API endpoint",
      "- just now, Worker A to you: Check schema change",
      "- just now, you to all: Tests running",
    ]);

    const addedEvents = sink.frames.filter((frame) => frame.kind === "event");
    expect(addedEvents.length).toBe(4);
  });

  it("validates and stores submit_result and posts a board notice", async () => {
    const rig = seedRunWithThreads();
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
    const tokenA = bridge.mintToken(BINDING_A);

    const bad = await bridge.handleToolCall(tokenA, "submit_result", { summary: "" });
    expect(bad.isError).toBe(true);
    expect(bridge.getSubmittedResult(tokenA)).toBeNull();

    const good = await bridge.handleToolCall(tokenA, "submit_result", {
      summary: "Added health endpoint",
      filesChanged: ["src/health.ts"],
      checks: [{ command: "pnpm test", passed: true }],
      openQuestions: [],
    });
    expect(good.isError).toBeUndefined();
    expect(bridge.getSubmittedResult(tokenA)).toEqual({
      summary: "Added health endpoint",
      filesChanged: ["src/health.ts"],
      checks: [{ command: "pnpm test", passed: true }],
      openQuestions: [],
    });
    expect(rig.store.listTeamMessages("run-1", { limit: 10 })).toHaveLength(1);
  });

  it("handles ask_agent side turns, records question+answer, and blocks recursion/cycles", async () => {
    const rig = seedRunWithThreads();
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
    const tokenA = bridge.mintToken(BINDING_A);
    const tokenB = bridge.mintToken(BINDING_B);

    const handler = vi.fn(async (req) => {
      // Simulate target trying to call ask_agent back to caller (cycle guard)
      const cyclic = await bridge.handleToolCall(tokenB, "ask_agent", {
        targetThreadId: "thread-a",
        question: "Wait, what about you?",
      });
      expect(cyclic.isError).toBe(true);
      expect(cyclic.content[0]?.text).toContain("recursive or cyclic");
      return `Use port 4317 for ${req.fromLabel}`;
    });
    bridge.registerRunAskHandler("run-1", handler);

    const selfCall = await bridge.handleToolCall(tokenA, "ask_agent", {
      targetThreadId: "thread-a",
      question: "Asking myself",
    });
    expect(selfCall.isError).toBe(true);

    const crossRun = await bridge.handleToolCall(tokenA, "ask_agent", {
      targetThreadId: "thread-other",
      question: "Wrong run",
    });
    expect(crossRun.isError).toBe(true);

    const reply = await bridge.handleToolCall(tokenA, "ask_agent", {
      targetThreadId: "thread-b",
      question: "Which port?",
    });
    expect(reply.isError).toBeUndefined();
    expect(reply.content[0]?.text).toBe("Use port 4317 for Worker A");
    expect(handler).toHaveBeenCalledTimes(1);

    const messages = rig.store.listTeamMessages("run-1", { limit: 10 });
    expect(messages.map((m) => ({ from: m.from.threadId, to: m.to, text: m.text }))).toEqual([
      { from: "thread-a", to: "thread-b", text: "Which port?" },
      { from: "thread-b", to: "thread-a", text: "Use port 4317 for Worker A" },
    ]);
  });

  it("enforces bounded ask_agent timeout and returns error on invalid token or unknown tool", async () => {
    const rig = seedRunWithThreads();
    const bridge = new TeamBridge({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      askTimeoutMs: 50,
      onAskAgent: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    const tokenA = bridge.mintToken(BINDING_A);

    const timedOut = await bridge.handleToolCall(tokenA, "ask_agent", {
      targetThreadId: "thread-b",
      question: "Will you hang?",
    });
    expect(timedOut.isError).toBe(true);
    expect(timedOut.content[0]?.text).toContain("timed out");

    const invalid = await bridge.handleToolCall("bad-token", "team_inbox", {});
    expect(invalid.isError).toBe(true);

    const unknown = await bridge.handleToolCall(tokenA, "does_not_exist", {});
    expect(unknown.isError).toBe(true);
  });

  it("ref-counts concurrent ask_agent callers and targets so finishing one call does not drop cycle guards", async () => {
    const rig = seedRunWithThreads();
    rig.unitOfWork.run((tx) => {
      tx.putThread(
        aThread({
          id: "thread-c",
          title: "Worker C",
          team: { runId: "run-1", taskId: "task-3", role: "worker" },
        }),
      );
    });
    const bridge = new TeamBridge({ store: rig.store, unitOfWork: rig.unitOfWork });
    const tokenA = bridge.mintToken(BINDING_A);
    const tokenB = bridge.mintToken(BINDING_B);
    const tokenC = bridge.mintToken({
      runId: "run-1",
      taskId: "task-3",
      threadId: "thread-c",
      role: "worker",
      label: "Worker C",
    });

    let releaseFirst: (() => void) | null = null;
    let releaseSecond: (() => void) | null = null;
    let firstStarted: (() => void) | null = null;
    let secondStarted: (() => void) | null = null;
    const waitFirstStarted = new Promise<void>((r) => {
      firstStarted = r;
    });
    const waitSecondStarted = new Promise<void>((r) => {
      secondStarted = r;
    });

    bridge.registerRunAskHandler("run-1", async (req) => {
      if (req.fromThreadId === "thread-a") {
        firstStarted?.();
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
        return "answer for A";
      }
      secondStarted?.();
      await new Promise<void>((r) => {
        releaseSecond = r;
      });
      return "answer for C";
    });

    const callA = bridge.handleToolCall(tokenA, "ask_agent", {
      targetThreadId: "thread-b",
      question: "from A",
    });
    const callC = bridge.handleToolCall(tokenC, "ask_agent", {
      targetThreadId: "thread-b",
      question: "from C",
    });
    await Promise.all([waitFirstStarted, waitSecondStarted]);

    // Finish A->B while C->B is still active; B must STILL be blocked from asking C.
    (releaseFirst as (() => void) | null)?.();
    expect((await callA).isError).toBeUndefined();

    const cyclicFromB = await bridge.handleToolCall(tokenB, "ask_agent", {
      targetThreadId: "thread-c",
      question: "cyclic back to C",
    });
    expect(cyclicFromB.isError).toBe(true);
    expect(cyclicFromB.content[0]?.text).toContain("recursive or cyclic");

    (releaseSecond as (() => void) | null)?.();
    expect((await callC).isError).toBeUndefined();
    rig.store.close();
  });
});
