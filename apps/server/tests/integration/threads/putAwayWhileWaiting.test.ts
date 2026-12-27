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

describe("putting a chat away while something waits for the owner", () => {
  let rig: ThreadTestRig;
  let cli: ScriptedCli;
  let threadId = "";

  const update = (patch: Patch) => rig.threads.update({ threadId, patch });
  const thread = () => rig.store.getThread(threadId);
  const request = () => rig.store.getRequest(threadId, "ask-1");
  const untilStatus = (status: string) => rig.waitFor(() => thread()?.status === status, WAIT_MS);
  const answer = async (statusAfter: string) => {
    const decision = { type: "option", optionId: "allow_once" } as const;
    await rig.threads.respond({ threadId, requestId: "ask-1", decision });
    cli.emit({ type: "request.resolved", requestId: "ask-1", outcome: "answered" });
    await untilStatus(statusAfter);
  };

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

  describe.each<[string, Patch]>([
    ["archiving", { archived: true }],
    ["settling", { lifecycle: "settled" }],
  ])("%s it while its running turn waits", (action, patch) => {
    beforeEach(async () => {
      cli.emit(ASKS);
      await untilStatus("waiting");
    });

    it("is refused, and changes nothing", async () => {
      const before = thread();
      await expect(update({ ...patch, title: "Done" })).rejects.toThrow(
        `This chat waits for your answer. Answer it, or stop the running turn, before ${action} it.`,
      );
      expect(thread()).toEqual(before);
      expect(cli.closes).toBe(0);
    });

    it("works once the owner has answered, and the turn goes on", async () => {
      await answer("running");
      await expect(update(patch)).resolves.toMatchObject(patch);
      expect(cli.closes).toBe(0);
      cli.emit(DONE);
      await untilStatus("idle");
    });
  });

  describe("when the turn is over and one of its agents waits", () => {
    const leaveAtWork = async (agentCount: number) => {
      cli.emit({ type: "background.updated", pendingCount: agentCount, agentCount }, DONE);
      await untilStatus("idle");
      cli.emit(ASKS);
      await untilStatus("waiting");
    };

    it.each([1, 3])("does not settle it, and leaves its %i agents alone", async (agentCount) => {
      await leaveAtWork(agentCount);
      const before = thread();
      await expect(update({ lifecycle: "settled" })).rejects.toThrow(
        "This chat waits for your answer. Answer it, or stop its agents, before settling it.",
      );
      expect(thread()).toEqual(before);
      expect(request()?.status).toBe("open");
      expect(cli.closes).toBe(0);
    });

    it("settles it once the owner has answered, and the agents go on", async () => {
      await leaveAtWork(3);
      await answer("idle");
      await expect(update({ lifecycle: "settled" })).resolves.toMatchObject({ agentsAtWork: 3 });
      expect(cli.closes).toBe(0);
    });

    it.each<Patch>([{ archived: true }, { archived: true, lifecycle: "settled" }])(
      "archives it at once, and ends what goes on in it: %o",
      async (patch) => {
        await leaveAtWork(1);
        await expect(update(patch)).resolves.toMatchObject(patch);
        expect(cli.closes).toBe(1);
        expect(request()?.status).toBe("cancelled");
        expect(thread()).toMatchObject({ ...patch, status: "idle" });
      },
    );
  });
});
