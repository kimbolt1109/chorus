import { setImmediate as nextTurn } from "node:timers/promises";

import type { ProviderSession, ShellEvent, TurnItem } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { outputKey, type LiveOutputEndReason } from "@/domain/streams/liveOutput.js";
import { createTempDir, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";
import { RecordingSink } from "@tests/support/streams.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

describe("ThreadService lifecycle (integration)", () => {
  const rigs: ThreadTestRig[] = [];

  function makeRig(...args: Parameters<typeof createThreadTestRig>): ThreadTestRig {
    const rig = createThreadTestRig(...args);
    rigs.push(rig);
    return rig;
  }

  afterEach(async () => {
    for (const rig of rigs.splice(0)) {
      await rig.close();
    }
    removeTempDirs();
  });

  it("creates a thread with an initial message, streams items, and settles to idle", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });

    const created = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Hello world",
      worktree: null,
      message: { text: "ping chorus", attachments: [] },
    });

    await rig.waitFor(() => rig.store.getThread(created.id)?.status === "idle");

    const thread = rig.store.getThread(created.id);
    expect(thread?.status).toBe("idle");
    expect(thread?.nativeSessionId).toBeTruthy();
    expect(thread?.lastRunId).toBeTruthy();

    const runs = rig.store.listRuns(created.id, { limit: 10 });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("completed");

    const items = rig.store.listItems(runs.map((run) => run.id));
    const assistant = items.find((entry) => entry.item.type === "assistant_message");
    expect(assistant?.item.type).toBe("assistant_message");
    if (assistant?.item.type === "assistant_message") {
      expect(assistant.item.text).toContain("ping chorus");
      expect(assistant.item.status).toBe("completed");
      expect(assistant.item.streaming).toBe(false);
    }
  });

  it("carries visible history into a new provider without changing the stored user message", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
      message: { text: "Scope is the release notes.", attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    await rig.threads.update({
      threadId: thread.id,
      patch: { profileId: "codex", model: { model: "replay-fast" } },
    });

    const send = async (text: string) => {
      const { runId } = await rig.threads.send({
        threadId: thread.id,
        text,
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
      expect(rig.store.getRun(runId)?.input.text).toBe(text);
      return rig.store.listItems([runId]).map(({ item }) => item);
    };
    const afterSwitch = await send("Continue with the outline.");
    expect(afterSwitch).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "assistant_message",
          text: expect.stringContaining("Scope is the release notes."),
        }),
      ]),
    );
    expect(rig.openCalls.at(-1)?.options.resume).toBeUndefined();

    const sameSession = await send("Finish the outline.");
    expect(sameSession).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "assistant_message",
          text: "Replay echo. You wrote:\n\n> Finish the outline.",
        }),
      ]),
    );
  });

  it("waits for a starting turn to settle before completing shutdown", async () => {
    let markCheckpointStarted!: () => void;
    const checkpointStarted = new Promise<void>((resolve) => {
      markCheckpointStarted = resolve;
    });
    let releaseCheckpoint!: (isRepository: boolean) => void;
    const checkpointResult = new Promise<boolean>((resolve) => {
      releaseCheckpoint = resolve;
    });
    const git = createWorkspaceForTests();
    const rig = makeRig({
      git: {
        ...git,
        async isRepository() {
          markCheckpointStarted();
          return checkpointResult;
        },
      },
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
    });
    const { runId } = await rig.threads.send({
      threadId: thread.id,
      text: "This turn is still starting.",
      attachments: [],
      delivery: "queue",
    });
    await checkpointStarted;
    let closed = false;
    const closing = rig.threads.shutdown().then(() => {
      closed = true;
    });
    try {
      await nextTurn();
      expect(closed).toBe(false);
    } finally {
      releaseCheckpoint(false);
      await closing;
    }
    expect(rig.store.getRun(runId)?.status).toBe("interrupted");
    expect(rig.openCalls).toHaveLength(0);
  });

  it("streams live command output through LiveOutputHub and closes the channel on completion", async () => {
    const rig = makeRig({
      replay: {
        stepDelayMs: 20,
        scenarios: [
          {
            id: "cmd-stream",
            title: "Command stream",
            match: "run cmd",
            steps: [
              {
                type: "command",
                command: "echo hi",
                output: "line-1\nline-2\n",
                exitCode: 0,
              },
            ],
          },
        ],
      },
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Command test",
      worktree: null,
    });

    const receivedChunks: Array<{ mode: "replace" | "append"; text: string }> = [];
    const endReasons: LiveOutputEndReason[] = [];
    let subscribedCommandId: string | null = null;

    rig.hub.subscribe(`thread:${thread.id}`, null, {
      send: (frame) => {
        if (frame.kind !== "event") return;
        const event = frame.event as { type: string; item?: TurnItem };
        if (
          event.type === "item.upserted" &&
          event.item?.type === "command" &&
          event.item.status === "running" &&
          subscribedCommandId === null
        ) {
          subscribedCommandId = event.item.id;
          rig.liveOutput.subscribe(outputKey(thread.id, event.item.id), {
            write: (mode, text) => receivedChunks.push({ mode, text }),
            end: (reason) => endReasons.push(reason),
          });
        }
      },
    });

    await rig.threads.send({
      threadId: thread.id,
      text: "run cmd",
      attachments: [],
      delivery: "queue",
    });

    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");

    expect(subscribedCommandId).not.toBeNull();
    const combined = receivedChunks.map((chunk) => chunk.text).join("");
    expect(combined).toContain("line-1\n");
    expect(combined).toContain("line-2\n");
    expect(endReasons).toEqual(["removed"]);
    expect(rig.liveOutput.isOpen(outputKey(thread.id, subscribedCommandId!))).toBe(false);
  });

  it("handles approval and question requests via threads.respond and resumes to completion", async () => {
    const rig = makeRig({
      replay: {
        scenarios: [
          {
            id: "approve-and-ask",
            title: "Approve and ask",
            match: "needs input",
            steps: [
              { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 },
              {
                type: "question",
                title: "Target environment",
                questions: [
                  {
                    id: "env",
                    prompt: "Which env?",
                    choices: ["staging", "prod"],
                    multiSelect: false,
                    allowFreeText: false,
                  },
                ],
              },
              { type: "text", text: "Finished after user answers." },
            ],
          },
        ],
      },
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      title: "Approvals",
      worktree: null,
    });

    await rig.threads.send({
      threadId: thread.id,
      text: "needs input",
      attachments: [],
      delivery: "queue",
    });

    // Wait for approval request.
    await rig.waitFor(() => rig.store.listRequests(thread.id, { status: "open" }).length === 1);
    expect(rig.store.getThread(thread.id)?.status).toBe("waiting");

    const approval = rig.store.listRequests(thread.id, { status: "open" })[0]!;
    expect(approval.request.kind).toBe("approval");
    await rig.threads.respond({
      threadId: thread.id,
      requestId: approval.request.id,
      decision: { type: "option", optionId: "allow_once" },
    });

    // Wait for question request.
    await rig.waitFor(() => {
      const open = rig.store.listRequests(thread.id, { status: "open" });
      return open.some((req) => req.request.kind === "question");
    });

    const question = rig.store.listRequests(thread.id, { status: "open" })[0]!;
    await rig.threads.respond({
      threadId: thread.id,
      requestId: question.request.id,
      decision: { type: "answers", answers: { env: "staging" } },
    });

    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");

    const resolvedApproval = rig.store.getRequest(thread.id, approval.request.id);
    expect(resolvedApproval?.status).toBe("answered");
    expect(resolvedApproval?.decision).toEqual({ type: "option", optionId: "allow_once" });

    const resolvedQuestion = rig.store.getRequest(thread.id, question.request.id);
    expect(resolvedQuestion?.status).toBe("answered");
    expect(resolvedQuestion?.decision).toEqual({ type: "answers", answers: { env: "staging" } });
  });

  it("supports FIFO queue, live steer, steer fallback to queue, and interrupt delivery", async () => {
    const rig = makeRig({
      replay: {
        stepDelayMs: 20,
        scenarios: [
          {
            id: "slow",
            title: "Slow",
            match: "slow-turn",
            steps: [
              { type: "delay", ms: 200 },
              { type: "text", text: "Slow finished." },
            ],
          },
        ],
      },
      adapterFactory: (profile, replay) => {
        if (profile.id !== "claude") return replay;
        return {
          ...replay,
          capabilities: () => ({ ...replay.capabilities(), supportsSteer: false }),
          open: async (openOptions) => {
            const session = await replay.open(openOptions);
            return {
              ...session,
              capabilities: { ...session.capabilities, supportsSteer: false },
              nativeSessionId: () => session.nativeSessionId(),
              startTurn: (input) => session.startTurn(input),
              steer: (input) => session.steer(input),
              interrupt: () => session.interrupt(),
              respond: (id, decision) => session.respond(id, decision),
              setModel: (model) => session.setModel(model),
              setMode: (mode) => session.setMode(mode),
              close: () => session.close(),
            };
          },
        };
      },
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Delivery modes",
      worktree: null,
    });

    // 1. Start slow turn, steer into it, and queue a follow-up turn.
    const first = await rig.threads.send({
      threadId: thread.id,
      text: "slow-turn",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "running");

    const steered = await rig.threads.send({
      threadId: thread.id,
      text: "also check edge cases",
      attachments: [],
      delivery: "steer",
    });
    expect(steered.runId).toBe(first.runId);

    const queued = await rig.threads.send({
      threadId: thread.id,
      text: "queued follow-up",
      attachments: [],
      delivery: "queue",
    });
    expect(queued.runId).not.toBe(first.runId);
    expect(rig.store.getThread(thread.id)?.queuedCount).toBe(1);

    await rig.waitFor(
      () =>
        rig.store.getRun(first.runId)?.status === "completed" &&
        rig.store.getRun(queued.runId)?.status === "completed" &&
        rig.store.getThread(thread.id)?.status === "idle",
    );

    const firstItems = rig.store.listItems([first.runId]);
    const texts = firstItems
      .filter((entry) => entry.item.type === "assistant_message")
      .map((entry) => (entry.item.type === "assistant_message" ? entry.item.text : ""));
    expect(texts.some((text) => text.includes("also check edge cases"))).toBe(true);

    // 2. Interrupt delivery stops active turn and runs the new turn next.
    const slow2 = await rig.threads.send({
      threadId: thread.id,
      text: "slow-turn",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "running");

    const urgent = await rig.threads.send({
      threadId: thread.id,
      text: "urgent replacement",
      attachments: [],
      delivery: "interrupt",
    });

    await rig.waitFor(
      () =>
        rig.store.getRun(slow2.runId)?.status === "interrupted" &&
        rig.store.getRun(urgent.runId)?.status === "completed" &&
        rig.store.getThread(thread.id)?.status === "idle",
    );

    // 3. Steer falls back to queue when provider does not support steering.
    const noSteerThread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      title: "No-steer fallback",
      worktree: null,
    });
    const baseRun = await rig.threads.send({
      threadId: noSteerThread.id,
      text: "slow-turn",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(noSteerThread.id)?.status === "running");

    const fallbackRun = await rig.threads.send({
      threadId: noSteerThread.id,
      text: "queued via steer fallback",
      attachments: [],
      delivery: "steer",
    });
    expect(fallbackRun.runId).not.toBe(baseRun.runId);
    await rig.waitFor(
      () =>
        rig.store.getRun(baseRun.runId)?.status === "completed" &&
        rig.store.getRun(fallbackRun.runId)?.status === "completed" &&
        rig.store.getThread(noSteerThread.id)?.status === "idle",
    );
  });

  it("forks with pending native fork resume, paginates history, archives, updates, and deletes", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const shellSink = new RecordingSink();
    rig.hub.subscribe("shell", null, shellSink);

    const parent = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Parent thread",
      worktree: null,
    });

    // Run 4 turns so we can test history pagination.
    for (let i = 1; i <= 4; i += 1) {
      const sent = await rig.threads.send({
        threadId: parent.id,
        text: `turn ${i}`,
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(sent.runId)?.status === "completed");
    }

    const page1 = rig.threads.history({ threadId: parent.id, beforeOrdinal: 4, maxRuns: 2 });
    expect(page1.runs.map((run) => run.ordinal)).toEqual([2, 3]);
    expect(page1.hasOlder).toBe(true);
    expect(page1.items.length).toBeGreaterThanOrEqual(2);

    const page2 = rig.threads.history({ threadId: parent.id, beforeOrdinal: 2, maxRuns: 2 });
    expect(page2.runs.map((run) => run.ordinal)).toEqual([1]);
    expect(page2.hasOlder).toBe(false);

    // Fork parent and verify child opens with resume: { nativeSessionId, fork: true }.
    const parentNativeId = rig.store.getThread(parent.id)?.nativeSessionId;
    expect(parentNativeId).toBeTruthy();

    const child = await rig.threads.fork({ threadId: parent.id, title: "Child fork" });
    expect(child.parent).toEqual({ threadId: parent.id, kind: "fork", throughOrdinal: 4 });

    const childRun = await rig.threads.send({
      threadId: child.id,
      text: "branch turn",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(childRun.runId)?.status === "completed");

    const forkOpen = rig.openCalls.at(-1);
    expect(forkOpen?.options.resume).toEqual({
      nativeSessionId: parentNativeId,
      fork: true,
    });

    // Update model/mode/title/pinned and archive/unarchive.
    const updated = await rig.threads.update({
      threadId: parent.id,
      patch: {
        title: "Renamed",
        pinned: true,
        model: { model: "replay-slow" },
        mode: "edits",
      },
    });
    expect(updated.title).toBe("Renamed");
    expect(updated.pinned).toBe(true);
    expect(updated.mode).toBe("edits");

    await rig.threads.update({ threadId: parent.id, patch: { archived: true } });
    expect(rig.threads.listArchived({ projectId: project.id }).map((t) => t.id)).toEqual([
      parent.id,
    ]);
    const shellEventsAfterArchive = shellSink.frames
      .filter((frame) => frame.kind === "event")
      .map((frame) => frame.event as ShellEvent);
    expect(
      shellEventsAfterArchive.some(
        (event) => event.type === "thread.removed" && event.threadId === parent.id,
      ),
    ).toBe(true);

    await rig.threads.update({ threadId: parent.id, patch: { archived: false } });
    expect(rig.threads.listArchived({ projectId: project.id })).toEqual([]);

    // Delete child thread cleanly.
    const childSink = new RecordingSink();
    rig.hub.subscribe(`thread:${child.id}`, null, childSink);
    await rig.threads.delete({ threadId: child.id });
    expect(rig.store.getThread(child.id)).toBeNull();
    expect(
      rig
        .threadEvents(childSink)
        .some((event) => event.type === "thread.removed" && event.threadId === child.id),
    ).toBe(true);
  });

  /** A session delegating to the replay one, counting closes and optionally swapping capabilities. */
  function wrapSession(
    session: ProviderSession,
    onClose: () => void,
    capabilities: ProviderSession["capabilities"] = session.capabilities,
  ): ProviderSession {
    return {
      capabilities,
      events: session.events,
      nativeSessionId: () => session.nativeSessionId(),
      startTurn: (input) => session.startTurn(input),
      steer: (input) => session.steer(input),
      interrupt: () => session.interrupt(),
      respond: (id, decision) => session.respond(id, decision),
      setModel: (model) => session.setModel(model),
      setMode: (mode) => session.setMode(mode),
      close: async () => {
        onClose();
        await session.close();
      },
    };
  }

  async function createIdleThread(
    rig: ThreadTestRig,
    projectId: string,
    text = "ping chorus",
  ): Promise<string> {
    const thread = await rig.threads.create({
      projectId,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
      message: { text, attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    return thread.id;
  }

  it("rests a thread quiet for ten minutes and resumes it on the next message", async () => {
    let nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    let closes = 0;
    const rig = makeRig({
      clock: () => new Date(nowMs).toISOString(),
      adapterFactory: (profile, replay) => ({
        ...replay,
        open: async (openOptions) =>
          wrapSession(await replay.open(openOptions), () => {
            closes += 1;
          }),
      }),
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const threadId = await createIdleThread(rig, project.id);
    const firstNativeId = rig.store.getThread(threadId)?.nativeSessionId;
    expect(firstNativeId).toBeTruthy();
    expect(rig.threads.listActiveSessions().map((entry) => entry.id)).toEqual([threadId]);

    nowMs += 9 * 60_000;
    await rig.threads.sweepLifecycle();
    expect(closes).toBe(0);
    expect(rig.threads.listActiveSessions().map((entry) => entry.id)).toEqual([threadId]);

    nowMs += 60_000;
    await rig.threads.sweepLifecycle();
    expect(closes).toBe(1);
    expect(rig.threads.listActiveSessions()).toEqual([]);

    const sent = await rig.threads.send({
      threadId,
      text: "are you still there",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(sent.runId)?.status === "completed");
    expect(rig.openCalls.at(-1)?.options.resume).toEqual({
      nativeSessionId: firstNativeId,
      fork: false,
    });
    expect(rig.store.getThread(threadId)?.status).toBe("idle");
    expect(closes).toBe(1);
  });

  it("an adapter event at minute nine moves the rest time to minute nineteen", async () => {
    let nowMs = Date.parse("2026-12-10T12:00:00.000Z");
    const rig = makeRig({ clock: () => new Date(nowMs).toISOString() });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const threadId = await createIdleThread(rig, project.id);

    nowMs += 9 * 60_000;
    const second = await rig.threads.send({
      threadId,
      text: "one more thing",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(second.runId)?.status === "completed");

    nowMs += 9 * 60_000 + 59_000;
    await rig.threads.sweepLifecycle();
    expect(rig.threads.listActiveSessions().map((entry) => entry.id)).toEqual([threadId]);

    nowMs += 1_000;
    await rig.threads.sweepLifecycle();
    expect(rig.threads.listActiveSessions()).toEqual([]);
  });

  it("never rests a thread while a turn runs, a message is queued, or an approval waits", async () => {
    let closes = 0;
    const rig = makeRig({
      replay: {
        stepDelayMs: 20,
        scenarios: [
          {
            id: "rest-slow",
            title: "Slow rest turn",
            match: "slow rest turn",
            steps: [
              { type: "delay", ms: 800 },
              { type: "text", text: "Slow finished." },
            ],
          },
          {
            id: "rest-approval",
            title: "Rest approval",
            match: "needs approval rest",
            steps: [
              { type: "command", command: "pnpm test", output: "ok\n", exitCode: 0 },
              { type: "text", text: "Approved and done." },
            ],
          },
        ],
      },
      adapterFactory: (profile, replay) => ({
        ...replay,
        open: async (openOptions) =>
          wrapSession(await replay.open(openOptions), () => {
            closes += 1;
          }),
      }),
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
    });
    const first = await rig.threads.send({
      threadId: thread.id,
      text: "slow rest turn",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "running");
    const queued = await rig.threads.send({
      threadId: thread.id,
      text: "queued behind slow",
      attachments: [],
      delivery: "queue",
    });
    expect(await rig.threads.restThreadSession(thread.id)).toBe(false);
    expect(closes).toBe(0);
    await rig.waitFor(
      () =>
        rig.store.getRun(first.runId)?.status === "completed" &&
        rig.store.getRun(queued.runId)?.status === "completed",
    );

    const approvalThread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
    });
    await rig.threads.send({
      threadId: approvalThread.id,
      text: "needs approval rest",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(
      () => rig.store.listRequests(approvalThread.id, { status: "open" }).length === 1,
    );
    expect(await rig.threads.restThreadSession(approvalThread.id)).toBe(false);
    const approval = rig.store.listRequests(approvalThread.id, { status: "open" })[0]!;
    await rig.threads.respond({
      threadId: approvalThread.id,
      requestId: approval.request.id,
      decision: { type: "option", optionId: "allow_once" },
    });
    await rig.waitFor(() => rig.store.getThread(approvalThread.id)?.status === "idle");
  });

  it("never rests a thread with background work pending, and rests it once that clears", async () => {
    let closes = 0;
    const rig = makeRig({
      replay: {
        scenarios: [
          {
            id: "rest-background",
            title: "Background work",
            match: "background work rest",
            steps: [
              { type: "background", pendingCount: 1 },
              { type: "text", text: "Done, with background work running." },
            ],
          },
          {
            id: "rest-background-clear",
            title: "Background cleared",
            match: "background clear rest",
            steps: [
              { type: "background", pendingCount: 0 },
              { type: "text", text: "Background cleared." },
            ],
          },
        ],
      },
      adapterFactory: (profile, replay) => ({
        ...replay,
        open: async (openOptions) =>
          wrapSession(await replay.open(openOptions), () => {
            closes += 1;
          }),
      }),
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const threadId = await createIdleThread(rig, project.id, "background work rest");
    expect(await rig.threads.restThreadSession(threadId)).toBe(false);
    expect(closes).toBe(0);

    const cleared = await rig.threads.send({
      threadId,
      text: "background clear rest",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(cleared.runId)?.status === "completed");
    expect(await rig.threads.restThreadSession(threadId)).toBe(true);
    expect(closes).toBe(1);
    expect(rig.threads.listActiveSessions()).toEqual([]);
  });

  it("never rests a thread whose tool cannot resume", async () => {
    let closes = 0;
    const rig = makeRig({
      adapterFactory: (profile, replay) => ({
        ...replay,
        capabilities: () => ({ ...replay.capabilities(), supportsResume: false }),
        open: async (openOptions) => {
          const session = await replay.open(openOptions);
          return wrapSession(
            session,
            () => {
              closes += 1;
            },
            { ...session.capabilities, supportsResume: false },
          );
        },
      }),
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const threadId = await createIdleThread(rig, project.id);
    expect(await rig.threads.restThreadSession(threadId)).toBe(false);
    expect(closes).toBe(0);
    expect(rig.threads.listActiveSessions().map((entry) => entry.id)).toEqual([threadId]);
  });
});
