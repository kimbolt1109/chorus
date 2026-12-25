import type {
  AdapterEvent,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderSession,
  UsageSnapshot,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { AsyncQueue } from "@/lib/asyncQueue.js";
import { aRequest, aRun, aThread } from "@tests/support/entities.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const STUB_CAPS: ProviderCapabilities = {
  permissionModes: ["ask", "full"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: false,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: false,
  supportsImages: false,
  streamsCommandOutput: true,
  hasBackgroundWork: false,
  reportsQuota: true,
};

describe("ThreadService crash settlement, recovery, and team primitives (integration)", () => {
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

  it("settles a thread to error (never wedged in running) when session.events crashes or ends mid-turn", async () => {
    let mode: "throw" | "eof" = "throw";
    const rig = makeRig({
      adapterFactory: (profile, fallback): ProviderAdapter => {
        if (profile.id !== "claude") return fallback;
        return {
          profile,
          capabilities: () => STUB_CAPS,
          probe: async () => fallback.probe(),
          readQuota: async () => null,
          open: async (): Promise<ProviderSession> => {
            const currentMode = mode;
            let triggerTurn: (() => void) | null = null;
            const turnReady = new Promise<void>((resolve) => {
              triggerTurn = resolve;
            });

            async function* crashingStream(): AsyncGenerator<AdapterEvent> {
              yield { type: "session.updated", status: "ready", nativeSessionId: "nat-crash" };
              await turnReady;
              yield { type: "turn.started" };
              yield {
                type: "item.updated",
                item: {
                  type: "assistant_message",
                  id: "m-partial",
                  status: "running",
                  text: "Partial output before crash",
                  streaming: true,
                },
              };
              if (currentMode === "throw") {
                throw new Error("CLI process segfaulted");
              }
              // Otherwise stream ends silently without turn.terminal.
            }

            return {
              capabilities: STUB_CAPS,
              events: crashingStream(),
              nativeSessionId: () => "nat-crash",
              startTurn: async () => {
                triggerTurn?.();
              },
              steer: async () => {
                throw new Error("unsupported");
              },
              interrupt: async () => undefined,
              respond: async () => undefined,
              setModel: async () => undefined,
              setMode: async () => undefined,
              close: async () => undefined,
            };
          },
        };
      },
    });

    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "full",
      title: "Crash test",
      worktree: null,
    });

    // 1. Stream throws mid-turn.
    mode = "throw";
    const run1 = await rig.threads.send({
      threadId: thread.id,
      text: "crash now",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "error");

    const failedRun1 = rig.store.getRun(run1.runId);
    expect(failedRun1?.status).toBe("failed");
    expect(failedRun1?.failure?.class).toBe("transport_error");
    expect(failedRun1?.failure?.message).toContain("segfaulted");
    expect(rig.store.getThread(thread.id)?.lastError?.class).toBe("transport_error");

    // 2. Stream ends cleanly without turn.terminal.
    mode = "eof";
    const run2 = await rig.threads.send({
      threadId: thread.id,
      text: "eof now",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(run2.runId)?.status === "failed");
    expect(rig.store.getThread(thread.id)?.status).toBe("error");
    expect(rig.store.getRun(run2.runId)?.failure?.class).toBe("transport_error");
  });

  it("forwards live quota.updated events to ProviderRegistry and closes non-reusable sessions", async () => {
    let openCount = 0;
    const liveQuota: UsageSnapshot = {
      profileId: "codex",
      windows: [{ id: "5h", label: "5-hour", usedPercent: 77, resetsAt: null, pool: null }],
      readAt: "2026-12-06T12:00:00.000Z",
      source: "live-event",
    };

    const rig = makeRig({
      adapterFactory: (profile, fallback): ProviderAdapter => {
        if (profile.id !== "codex") return fallback;
        return {
          profile,
          capabilities: () => STUB_CAPS,
          probe: async () => fallback.probe(),
          readQuota: async () => null,
          open: async (): Promise<ProviderSession> => {
            openCount += 1;
            const queue = new AsyncQueue<AdapterEvent>();
            return {
              capabilities: STUB_CAPS,
              events: queue,
              nativeSessionId: () => `codex-${openCount}`,
              startTurn: async () => {
                queue.push({ type: "turn.started" });
                queue.push({ type: "quota.updated", usage: liveQuota });
                queue.push({
                  type: "turn.terminal",
                  status: "completed",
                  sessionReusable: false,
                });
              },
              steer: async () => {
                throw new Error("unsupported");
              },
              interrupt: async () => undefined,
              respond: async () => undefined,
              setModel: async () => undefined,
              setMode: async () => undefined,
              close: async () => {
                queue.end();
              },
            };
          },
        };
      },
    });

    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "codex",
      model: { model: "gpt-5" },
      mode: "full",
      title: "Quota and non-reusable",
      worktree: null,
    });

    const first = await rig.threads.send({
      threadId: thread.id,
      text: "one",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(first.runId)?.status === "completed");
    expect(rig.providers.getEntry("codex")?.quota).toEqual(liveQuota);

    // Second turn must open a brand-new session because sessionReusable was false.
    const second = await rig.threads.send({
      threadId: thread.id,
      text: "two",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(second.runId)?.status === "completed");
    expect(openCount).toBe(2);
  });

  it("settles orphaned running threads, runs, items, and open requests on recoverOnStartup()", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });

    rig.store.transaction((tx) => {
      tx.putThread(
        aThread({
          id: "t-orphan",
          projectId: project.id,
          profileId: "replay",
          status: "waiting",
          queuedCount: 2,
          lastRunId: "r-active",
        }),
      );
      tx.putRun(
        aRun({
          id: "r-active",
          threadId: "t-orphan",
          ordinal: 1,
          status: "waiting",
          endedAt: null,
        }),
      );
      tx.putRun(
        aRun({
          id: "r-queued",
          threadId: "t-orphan",
          ordinal: 2,
          status: "queued",
          startedAt: null,
          endedAt: null,
        }),
      );
      tx.putItem("t-orphan", "r-active", {
        type: "assistant_message",
        id: "m-1",
        status: "running",
        text: "Still typing...",
        streaming: true,
      });
      tx.putRequest(
        aRequest({
          threadId: "t-orphan",
          runId: "r-active",
          status: "open",
        }),
      );
    });

    rig.threads.recoverOnStartup();

    const thread = rig.store.getThread("t-orphan");
    expect(thread?.status).toBe("stopped");
    expect(thread?.queuedCount).toBe(0);
    expect(thread?.lastError?.code).toBe("server_restarted");

    expect(rig.store.getRun("r-active")?.status).toBe("interrupted");
    expect(rig.store.getRun("r-active")?.failure?.code).toBe("server_restarted");
    expect(rig.store.getRun("r-queued")?.status).toBe("interrupted");

    const openRequests = rig.store.listRequests("t-orphan", { status: "open" });
    expect(openRequests).toEqual([]);
    expect(rig.store.getRequest("t-orphan", "req-1")?.status).toBe("cancelled");

    const items = rig.store.listItems(["r-active"]);
    expect(items[0]?.item.status).toBe("interrupted");
    if (items[0]?.item.type === "assistant_message") {
      expect(items[0].item.streaming).toBe(false);
    }
  });

  it("creates team threads, runs team turns returning finalText, supports abort, and closes sessions", async () => {
    const rig = makeRig({
      replay: {
        stepDelayMs: 10,
        scenarios: [
          {
            id: "team-worker",
            title: "Team worker",
            match: "implement endpoint",
            steps: [
              { type: "text", text: "Thinking through the plan." },
              { type: "tool_call", kind: "read", title: "Read server.ts" },
              { type: "text", text: "FINAL_RESULT: endpoint implemented" },
            ],
          },
          {
            id: "team-slow",
            title: "Team slow",
            match: "abortable-task",
            steps: [
              { type: "delay", ms: 2000 },
              { type: "text", text: "never reached" },
            ],
          },
        ],
      },
    });
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });

    const teamThread = rig.threads.createTeamThread({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Worker task-1",
      worktree: null,
      team: { runId: "team-run-1", taskId: "task-1", role: "worker" },
    });
    expect(teamThread.team).toEqual({ runId: "team-run-1", taskId: "task-1", role: "worker" });

    const outcome = await rig.threads.runTeamTurn(
      teamThread.id,
      { text: "implement endpoint", attachments: [] },
      { systemPromptAppend: "You are a Chorus worker." },
    );
    expect(outcome.status).toBe("completed");
    expect(outcome.finalText).toBe("FINAL_RESULT: endpoint implemented");
    expect(outcome.failure).toBeNull();
    expect(rig.openCalls.at(-1)?.options.systemPromptAppend).toBe("You are a Chorus worker.");

    // Abort an in-flight team turn via AbortSignal.
    const controller = new AbortController();
    const pendingAbort = rig.threads.runTeamTurn(
      teamThread.id,
      { text: "abortable-task", attachments: [] },
      { signal: controller.signal },
    );
    await rig.waitFor(() => rig.store.getThread(teamThread.id)?.status === "running");
    controller.abort();

    const aborted = await pendingAbort;
    expect(aborted.status).toBe("interrupted");

    await rig.threads.closeThreadSession(teamThread.id);
    expect(rig.store.getThread(teamThread.id)?.status).toBe("stopped");
  });

  it("keeps a reviewer on its assigned model in read-only Plan mode", async () => {
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const options = {
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      title: "Reviewer for task-1",
      worktree: null,
      team: { runId: "team-run-1", taskId: "task-1", role: "reviewer" as const },
    };
    expect(() => rig.threads.createTeamThread({ ...options, mode: "ask" })).toThrow(/Plan mode/);
    const thread = rig.threads.createTeamThread({ ...options, mode: "plan" });
    for (const patch of [{ mode: "full" as const }, { model: { model: "replay-slow" } }]) {
      await expect(rig.threads.update({ threadId: thread.id, patch })).rejects.toThrow(/Plan mode/);
    }

    const turn = await rig.threads.runTeamTurn(thread.id, {
      text: "Inspect the diff",
      attachments: [],
    });
    expect(turn.status).toBe("completed");
    expect(rig.openCalls.at(-1)?.options).toMatchObject({ mode: "plan", model: options.model });
    // The reviewer starts in the worker's folder, so it must not run hooks written there.
    expect(rig.openCalls.at(-1)?.options.disableHooks).toBe(true);

    const approval = aRequest({ threadId: thread.id, runId: turn.runId });
    rig.unitOfWork.run((tx) => tx.putRequest(approval));
    await expect(
      rig.threads.respond({
        threadId: thread.id,
        requestId: approval.request.id,
        decision: { type: "option", optionId: "allow" },
      }),
    ).rejects.toThrow(/cannot accept tool approvals/);
    expect(rig.store.getRequest(thread.id, approval.request.id)?.status).toBe("open");
  });
});
