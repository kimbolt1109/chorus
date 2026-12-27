import type { AdapterEvent, RpcParams } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRepo, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const DONE = { type: "turn.terminal", status: "completed", sessionReusable: true } as const;
const ASKS: AdapterEvent = {
  type: "request.opened",
  request: {
    kind: "approval",
    id: "ask-1",
    subject: "command",
    title: "Bash",
    detail: "rm -rf build",
    options: [{ id: "allow_once", label: "Allow", kind: "allow_once" }],
    openedAt: "2026-12-27T00:00:00.000Z",
  },
};

type Patch = RpcParams<"threads.update">["patch"];

describe.each<[string, Patch, string]>([
  ["archived", { archived: true }, "archiving it"],
  ["settled", { lifecycle: "settled" }, "settling it"],
])("a chat that is %s while something waits for the owner", (_action, patch, doing) => {
  let rig: ThreadTestRig;
  let cli: ScriptedCli;
  let threadId = "";

  const update = (more: Patch = {}) =>
    rig.threads.update({ threadId, patch: { ...patch, ...more } });
  const thread = () => rig.store.getThread(threadId);
  const untilStatus = (status: string) => rig.waitFor(() => thread()?.status === status, WAIT_MS);

  beforeEach(async () => {
    cli = new ScriptedCli();
    rig = createThreadTestRig({
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => cli.session(),
      }),
    });
    const project = await rig.projects.addProject({ path: createRepo().dir });
    const created = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: {},
    });
    threadId = created.id;
    await rig.threads.send({ threadId, text: "go", attachments: [], delivery: "queue" });
    await rig.waitFor(() => cli.sent.length === 1, WAIT_MS);
  });

  afterEach(async () => {
    await rig.close();
    removeTempDirs();
  });

  it("stays where it is, unchanged, when its running turn waits", async () => {
    cli.emit(ASKS);
    await untilStatus("waiting");
    const before = thread();

    await expect(update({ title: "Done" })).rejects.toThrow(
      `This chat waits for your answer. Answer it, or stop the running turn, before ${doing}.`,
    );
    expect(thread()).toEqual(before);
    expect(cli.closes).toBe(0);
  });

  it("goes once the owner has answered, and its turn goes on", async () => {
    cli.emit(ASKS);
    await untilStatus("waiting");
    const decision = { type: "option", optionId: "allow_once" } as const;
    await rig.threads.respond({ threadId, requestId: "ask-1", decision });
    cli.emit({ type: "request.resolved", requestId: "ask-1", outcome: "answered" });
    await untilStatus("running");

    await expect(update()).resolves.toMatchObject(patch);
    expect(cli.closes).toBe(0);
    cli.emit(DONE);
    await untilStatus("idle");
  });

  it("goes at once when only an agent of an earlier turn waits, and ends that agent", async () => {
    cli.emit({ type: "background.updated", pendingCount: 1, agentCount: 1 }, DONE);
    await untilStatus("idle");
    cli.emit(ASKS);
    await untilStatus("waiting");

    await expect(update()).resolves.toMatchObject(patch);
    expect(cli.closes).toBe(1);
    expect(rig.store.getRequest(threadId, "ask-1")?.status).toBe("cancelled");
    expect(thread()).toMatchObject({ ...patch, status: "idle" });
  });
});
