import type { AdapterEvent, ProviderCapabilities } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { replayCapabilities } from "@/infrastructure/providers/replay/replayCapabilities.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const LIGHT = { lean: true, keepUserSettings: true, keepProjectServers: true };
const FULL = { lean: undefined, keepUserSettings: undefined, keepProjectServers: undefined };

describe("a light thread", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function openThread(
    light: boolean | undefined,
    offered: Partial<ProviderCapabilities> = { lightThreads: "keepsProject" },
  ) {
    const capabilities = { ...replayCapabilities(), ...offered };
    /** What the session still runs in the background when its next turn ends. */
    const background = { tasks: 0 };
    async function* withBackground(events: AsyncIterable<AdapterEvent>) {
      for await (const event of events) {
        if (event.type === "turn.terminal") {
          const pendingCount = background.tasks;
          yield { type: "background.updated", pendingCount, agentCount: 0 } as const;
        }
        yield event;
      }
    }
    const rig = createThreadTestRig({
      adapterFactory: (_profile, replay) => ({
        profile: replay.profile,
        capabilities: () => capabilities,
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: async (options) => {
          const session = await replay.open(options);
          return Object.defineProperties(session, {
            capabilities: { value: capabilities },
            events: { value: withBackground(session.events) },
          });
        },
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
      ...(light === undefined ? {} : { light }),
    });
    const send = async (threadId: string) => {
      const { runId } = await rig.threads.send({
        threadId,
        text: "ping",
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed");
    };
    const opened = () =>
      rig.openCalls.map(({ options }) => ({
        lean: options.lean,
        keepUserSettings: options.keepUserSettings,
        keepProjectServers: options.keepProjectServers,
      }));
    return { rig, project, thread, send, opened, background };
  }

  it("starts lean, with the owner's rules and the project's own servers", async () => {
    const { rig, thread, send, opened } = await openThread(true);
    await send(thread.id);
    expect(rig.store.getThread(thread.id)?.light).toBe(true);
    expect(opened()).toEqual([LIGHT]);
  });

  it("is a choice: a thread is full unless it was asked for", async () => {
    const { rig, thread, send, opened } = await openThread(undefined);
    await send(thread.id);
    expect(rig.store.getThread(thread.id)?.light).toBeUndefined();
    expect(opened()).toEqual([FULL]);
  });

  it("opens a new session that resumes the conversation when it is switched, both ways", async () => {
    const { rig, thread, send, opened } = await openThread(false);
    await send(thread.id);
    const native = rig.store.getThread(thread.id)?.nativeSessionId;
    expect(native).toEqual(expect.any(String));

    await rig.threads.update({ threadId: thread.id, patch: { light: true } });
    await send(thread.id);
    await send(thread.id);
    await rig.threads.update({ threadId: thread.id, patch: { light: false } });
    await send(thread.id);

    expect(opened()).toEqual([FULL, LIGHT, FULL]);
    expect(rig.openCalls.map(({ options }) => options.resume)).toEqual([
      undefined,
      { nativeSessionId: native, fork: false },
      { nativeSessionId: native, fork: false },
    ]);
  });

  it("does not end work in the background: the switch waits until that is done", async () => {
    for (const light of [true, false]) {
      const [before, after] = light ? [FULL, LIGHT] : [LIGHT, FULL];
      const { rig, thread, send, opened, background } = await openThread(!light);
      background.tasks = 1;
      await send(thread.id);
      await rig.threads.update({ threadId: thread.id, patch: { light } });
      background.tasks = 0;
      await send(thread.id);
      expect(opened()).toEqual([before]);

      await send(thread.id);
      expect(opened()).toEqual([before, after]);
    }
  });

  it("takes no words from a device without write access while its light session lives on", async () => {
    const { rig, thread, send, opened, background } = await openThread(true);
    background.tasks = 1;
    await send(thread.id);
    await rig.threads.update({ threadId: thread.id, patch: { light: false } });
    const fromPhone = async () => {
      const message = { threadId: thread.id, text: "ping", attachments: [] };
      const { runId } = await rig.threads.send(
        { ...message, delivery: "queue" },
        { withoutWriteAccess: true },
      );
      await rig.waitFor(() => /completed|interrupted/.test(rig.store.getRun(runId)?.status ?? ""));
      return rig.store.getRun(runId)?.status;
    };

    expect(await fromPhone()).toBe("interrupted");
    background.tasks = 0;
    await send(thread.id);
    expect(await fromPhone()).toBe("completed");
    expect(opened()).toEqual([LIGHT, FULL]);
  });

  it("does not hold back a change to full access with it", async () => {
    const { rig, thread, send, opened, background } = await openThread(false);
    background.tasks = 1;
    await send(thread.id);
    await rig.threads.update({ threadId: thread.id, patch: { light: true, mode: "full" } });
    await send(thread.id);
    expect(opened()).toEqual([FULL, LIGHT]);
  });

  it("keeps its session when something else about the thread changes", async () => {
    const { rig, thread, send, opened } = await openThread(true);
    await send(thread.id);
    await rig.threads.update({ threadId: thread.id, patch: { title: "Renamed", light: true } });
    await send(thread.id);
    expect(opened()).toEqual([LIGHT]);
  });

  it("passes it on to a fork", async () => {
    const { rig, thread, send, opened } = await openThread(true);
    await send(thread.id);
    const fork = await rig.threads.fork({ threadId: thread.id });
    expect(fork.light).toBe(true);
    await send(fork.id);
    expect(opened()).toEqual([LIGHT, LIGHT]);
  });

  it("is a full one with a provider that has no light mode, and is not reopened for it", async () => {
    const { rig, thread, send, opened } = await openThread(true, {});
    await send(thread.id);
    await rig.threads.update({ threadId: thread.id, patch: { light: false } });
    await send(thread.id);
    expect(opened()).toEqual([FULL]);
  });

  it("does not change how a team's agents start", async () => {
    const { rig, project, opened } = await openThread(undefined);
    for (const role of ["conductor", "worker"] as const) {
      const agent = rig.threads.createTeamThread({
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        title: role,
        worktree: null,
        team: { runId: "run-1", taskId: null, role },
      });
      await rig.threads.update({ threadId: agent.id, patch: { light: true } });
      await rig.threads.runTeamTurn(agent.id, { text: "hello", attachments: [] });
    }
    expect(opened()).toEqual([FULL, { ...LIGHT, keepProjectServers: undefined }]);
  });
});
