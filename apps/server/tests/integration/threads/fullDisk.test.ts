import {
  applyThreadEvent,
  type AdapterEvent,
  type ProviderAdapter,
  type Thread,
  type ThreadEvent,
  type ThreadSnapshot,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";
import { createStepClock } from "@tests/support/backends.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";
import { openStoreOnSmallDisk } from "@tests/support/smallDisk.js";
import { RecordingSink } from "@tests/support/streams.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
/** More than a database page holds, so a full disk has no place for it. */
const LONG = "all work and no play. ".repeat(500);

const reply = (text: string, streaming: boolean): AdapterEvent => ({
  type: "item.updated",
  item: {
    id: "reply",
    type: "assistant_message",
    status: streaming ? "running" : "completed",
    text,
    streaming,
  },
});
const done: AdapterEvent = { type: "turn.terminal", status: "completed", sessionReusable: true };

describe("a chat on a full disk", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function setUp() {
    const clock = createStepClock();
    const disk = openStoreOnSmallDisk(clock);
    const cli = new ScriptedCli();
    const rig = createThreadTestRig({
      clock,
      store: disk.store,
      adapterFactory: (profile, fallback): ProviderAdapter => ({
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        probe: async () => fallback.probe(),
        readQuota: async () => null,
        open: async () => cli.session(),
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: null,
    });
    const send = async (text: string) => {
      const sent = { threadId: thread.id, text, attachments: [], delivery: "queue" as const };
      return (await rig.threads.send(sent)).runId;
    };
    const until = (check: () => boolean) => rig.waitFor(check, WAIT_MS);
    const statusOf = (runId: string) => rig.store.getRun(runId)?.status;
    const replyIn = (runId: string) => {
      const item = rig.store.listItems([runId]).find((entry) => entry.item.id === "reply")?.item;
      return item?.type === "assistant_message" ? item.text : null;
    };
    return { rig, disk, cli, projectId: project.id, thread, send, until, statusOf, replyIn };
  }

  const refusals = (rig: ThreadTestRig) => rig.logs.filter(({ level }) => level === "error").length;

  it("keeps a reply that could not be saved while it was written, and saves it once there is room", async () => {
    const { rig, disk, cli, send, until, statusOf, replyIn } = await setUp();
    const runId = await send("go");
    await until(() => cli.sent.length === 1);

    disk.fill();
    cli.emit(reply(LONG, true));
    await until(() => refusals(rig) > 0);
    expect(replyIn(runId)).toBeNull();
    disk.makeRoom();

    await until(() => replyIn(runId) === LONG);
    expect(statusOf(runId)).toBe("running");
    cli.emit(done);
    await until(() => statusOf(runId) === "completed");
  });

  it("ends a turn that ended while nothing could be saved, and then runs the message behind it", async () => {
    const { rig, disk, cli, thread, send, until, statusOf, replyIn } = await setUp();
    const first = await send(LONG);
    await until(() => cli.sent.length === 1);
    const second = await send(`${LONG} once more`);

    disk.fill();
    cli.emit(reply(LONG, false), done);
    await until(() => refusals(rig) > 0);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(cli.sent).toHaveLength(1);
    disk.makeRoom();

    await until(() => cli.sent.length === 2);
    expect(statusOf(first)).toBe("completed");
    expect(replyIn(first)).toBe(LONG);
    cli.emit(done);
    await until(() => statusOf(second) === "completed");
    expect(rig.store.getThread(thread.id)).toMatchObject({ status: "idle", queuedCount: 0 });
  });

  it("can put the files back to where a turn began that was started on a full disk", async () => {
    const { rig, disk, cli, thread, send, until, statusOf } = await setUp();
    vi.spyOn(rig.git, "isRepository").mockResolvedValue(true);
    vi.spyOn(rig.git, "createCheckpoint").mockImplementationOnce(async () => {
      disk.fill();
      return "0123456789abcdef";
    });
    const runId = await send(LONG);
    await until(() => cli.sent.length === 1);
    disk.makeRoom();
    cli.emit(done);
    await until(() => statusOf(runId) === "completed");

    expect(rig.store.getRun(runId)?.checkpointRef).toBe(`${thread.id}/${runId}`);
  });

  it("answers a team at once, though the end of its agent's turn cannot be saved yet", async () => {
    const { rig, disk, cli, projectId, until, statusOf } = await setUp();
    const worker = rig.threads.createTeamThread({
      projectId,
      profileId: "claude",
      model: { model: "opus" },
      mode: "full",
      title: "worker",
      worktree: null,
      team: { runId: "team-1", taskId: "task-1", role: "worker" },
    });
    let outcome: TeamTurnOutcome | undefined;
    const input = { text: LONG, attachments: [] };
    void rig.threads.runTeamTurn(worker.id, input).then((result) => {
      outcome = result;
    });
    await until(() => cli.sent.length === 1);

    disk.fill();
    cli.emit(reply(LONG, false), done);
    await until(() => outcome !== undefined);

    expect(outcome).toMatchObject({ status: "completed", finalText: LONG });
    expect(statusOf(outcome!.runId)).toBe("running");
    disk.makeRoom();
    await until(() => statusOf(outcome!.runId) === "completed");
  });

  it("says why it cannot take a message, and keeps no place for it in the queue", async () => {
    const { rig, disk, cli, thread, send, until, statusOf } = await setUp();
    disk.fill();
    await expect(send(LONG)).rejects.toThrow(
      "Uriel cannot save this now, because the disk is full.",
    );
    disk.makeRoom();

    const runId = await send("again");
    await until(() => cli.sent.length === 1);
    cli.emit(done);
    await until(() => statusOf(runId) === "completed");
    expect(cli.sent).toEqual(["again"]);
    expect(rig.store.getThread(thread.id)?.queuedCount).toBe(0);
  });

  it("stops a turn that the owner stops, though that cannot be saved yet", async () => {
    const { rig, disk, cli, thread, send, until, statusOf } = await setUp();
    const runId = await send(LONG);
    await until(() => cli.sent.length === 1);
    const queued = await send(LONG);

    disk.fill();
    await rig.threads.interrupt({ threadId: thread.id });
    expect(cli.stops).toHaveLength(1);
    disk.makeRoom();

    await until(() => statusOf(runId) === "interrupted" && statusOf(queued) === "interrupted");
    expect(rig.store.getThread(thread.id)).toMatchObject({ status: "stopped", queuedCount: 0 });
  });

  it("tells the owner after a minute that it cannot save and why, and later that all is saved", async () => {
    const { rig, disk, cli, thread, send, until, replyIn } = await setUp();
    const runId = await send("go");
    await until(() => cli.sent.length === 1);
    const sink = new RecordingSink();
    rig.hub.subscribe(`thread:${thread.id}`, null, sink);
    const snapshots = () => sink.frames.filter((frame) => frame.kind === "snapshot");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    disk.fill();
    cli.emit(reply(LONG, false));
    await vi.waitFor(() => expect(refusals(rig)).toBeGreaterThan(0), { timeout: WAIT_MS });
    await vi.advanceTimersByTimeAsync(55_000);
    expect(snapshots()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(snapshots()).toHaveLength(2);
    const { items } = snapshots()[1]!.data as ThreadSnapshot;
    expect(items.at(-1)).toEqual({
      runId,
      item: {
        id: `not-saved-${runId}`,
        type: "notice",
        status: "completed",
        level: "warning",
        text: "Uriel cannot save this chat, because the disk is full. It keeps the newest part in memory and goes on trying, so do not close Uriel before that is over.",
      },
    });
    expect(sink.kinds().at(-1)).toBe("sync");

    await vi.advanceTimersByTimeAsync(120_000);
    expect(snapshots()).toHaveLength(2);
    disk.makeRoom();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(replyIn(runId)).toBe(LONG);
    const last = rig.threadEvents(sink).at(-1);
    expect(last).toMatchObject({
      type: "item.upserted",
      runId,
      item: { id: `not-saved-${runId}`, type: "notice", level: "info" },
    });
    expect(last).toHaveProperty(
      "item.text",
      "For 3 minutes Uriel could not save this chat, because the disk was full. Everything is saved now.",
    );
  });

  it("says at last that all is saved in an open chat that could not be saved twice in one turn", async () => {
    const { rig, disk, cli, thread, send, until } = await setUp();
    await send("go");
    await until(() => cli.sent.length === 1);
    /** The chat as an open client has it. */
    let shown: ThreadSnapshot | null = null;
    rig.hub.subscribe(`thread:${thread.id}`, null, {
      send: (frame) => {
        if (frame.kind === "snapshot") shown = frame.data as ThreadSnapshot;
        if (frame.kind !== "event" || shown === null) return;
        shown = applyThreadEvent(shown, frame.event as ThreadEvent);
      },
    });
    const levels = () =>
      (shown?.items ?? []).flatMap(({ item }) => (item.type === "notice" ? [item.level] : []));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    for (const count of [1, 2]) {
      const before = refusals(rig);
      disk.fill();
      cli.emit(reply(LONG.repeat(count), false));
      await vi.waitFor(() => expect(refusals(rig)).toBeGreaterThan(before), { timeout: WAIT_MS });
      await vi.advanceTimersByTimeAsync(70_000);
      expect(levels()).toEqual(["warning"]);
      disk.makeRoom();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(levels()).toEqual(["info"]);
    }
  });

  it("saves nothing more of a chat that was deleted before there was room", async () => {
    const { rig, disk, cli, thread, send, until } = await setUp();
    const runId = await send("go");
    await until(() => cli.sent.length === 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    disk.fill();
    cli.emit(reply(LONG, false));
    await vi.waitFor(() => expect(refusals(rig)).toBeGreaterThan(0), { timeout: WAIT_MS });
    disk.makeRoom();
    await rig.threads.delete({ threadId: thread.id });
    const before = rig.logs.length;
    await vi.advanceTimersByTimeAsync(15_000);

    expect(rig.store.listItems([runId])).toEqual([]);
    expect(rig.logs.slice(before)).toEqual([]);
  });

  it("goes on with a turn when the usage limits it reports cannot be saved", async () => {
    const { rig, cli, send, until, statusOf, replyIn } = await setUp();
    const runId = await send("go");
    await until(() => cli.sent.length === 1);
    vi.spyOn(rig.providers, "recordLiveQuota").mockImplementation(() => {
      throw new StoreRefusedError("full");
    });

    const usage = { profileId: "claude", windows: [], readAt: "2026-12-28T00:00:00.000Z" };
    cli.emit({ type: "quota.updated", usage: { ...usage, source: "live-event" } });
    cli.emit(reply("Done.", false), done);
    await until(() => !["running", "queued"].includes(statusOf(runId) ?? ""));

    expect(statusOf(runId)).toBe("completed");
    expect(replyIn(runId)).toBe("Done.");
    expect(rig.logs.map(({ message }) => message)).toContain("could not save a quota");
  });

  it("saves the end of a turn that is stopped as Uriel closes, when there is room by then", async () => {
    const { rig, disk, cli, send, until, statusOf } = await setUp();
    const runId = await send(LONG);
    await until(() => cli.sent.length === 1);
    let thread: Thread | null = null;

    disk.fill();
    cli.emit(reply(LONG, false));
    await until(() => refusals(rig) > 0);
    disk.makeRoom();
    await rig.threads.shutdown();
    thread = rig.store.getThread(rig.store.getRun(runId)!.threadId);

    expect(statusOf(runId)).toBe("interrupted");
    expect(thread?.status).toBe("stopped");
  });
});
