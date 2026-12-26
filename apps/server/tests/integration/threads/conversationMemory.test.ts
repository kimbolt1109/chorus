import { ProviderError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  createConversationRig,
  type ConversationRig,
  type ConversationRigOptions,
} from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

const LOST = new ProviderError({
  class: "validation_error",
  code: "resume_target_not_found",
  message: "No conversation found",
  retryable: false,
});

/** Works for a while, then hits the account's usage limit. */
const LIMITED: ReplayScenario = {
  id: "limited",
  title: "Usage limit midway",
  match: "^Implement the importer",
  steps: [
    { type: "file_change", path: "importer.ts", content: "export const sep = ';';\n" },
    { type: "text", text: "Parser done. Left to do: quoted fields." },
    { type: "usage_limit", resetsAt: "2026-12-27T00:00:00Z" },
  ],
};

describe("what a provider is told of a conversation it did not have", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function open(options: ConversationRigOptions = {}): Promise<ConversationRig> {
    const made = await createConversationRig(options);
    rigs.push(made);
    return made;
  }

  describe("after a turn that failed", () => {
    it("holds the request, the partial reply and why it ended", async () => {
      const { start, say, switchTo, sent, rig } = await open({ scenarios: [LIMITED] });
      const thread = await start("claude", "Implement the importer. Never touch queue.db.");
      expect(rig.store.getThread(thread.id)?.status).toBe("error");

      await switchTo(thread.id, "codex");
      await say(thread.id, "continue");

      const told = sent.at(-1)!;
      expect(told.profileId).toBe("codex");
      expect(told.text).toContain("Never touch queue.db.");
      expect(told.text).toContain("Left to do: quoted fields.");
      expect(told.text).toMatch(/ended early: .*usage limit/i);
      expect(told.text.endsWith("\n\ncontinue")).toBe(true);
    });
  });

  describe("in a fork without a native session to branch", () => {
    const RULE = "The port must stay 4173.";
    const noFork = { capabilities: { qwen: { supportsFork: false } } };

    it("holds the parent's turns when the provider cannot fork", async () => {
      const { start, say, sent, rig, notices } = await open(noFork);
      const parent = await start("qwen", RULE);
      await say(parent.id, "Also never edit the lockfile.");
      const fork = await rig.threads.fork({ threadId: parent.id });
      const run = await say(fork.id, "Which port?");

      const told = sent.at(-1)!;
      expect(told.resume).toBeUndefined();
      expect(told.text).toContain(RULE);
      expect(told.text).toContain("Also never edit the lockfile.");
      expect(told.text.endsWith("\n\nWhich port?")).toBe(true);
      expect(notices(run.id)).toEqual([]);
    });

    it("leaves out what was said in the parent after the fork", async () => {
      const { start, say, sent, rig } = await open(noFork);
      const parent = await start("qwen", RULE);
      const fork = await rig.threads.fork({ threadId: parent.id });
      await say(parent.id, "a later idea");
      await say(fork.id, "Which port?");

      expect(sent.at(-1)!.text).toContain(RULE);
      expect(sent.at(-1)!.text).not.toContain("a later idea");
    });

    it("finds the fork point of a fork stored before it was recorded", async () => {
      const { start, say, sent, rig } = await open(noFork);
      const parent = await start("qwen", RULE);
      const fork = await rig.threads.fork({ threadId: parent.id });
      rig.store.transaction((tx) =>
        tx.putThread({ ...fork, parent: { threadId: parent.id, kind: "fork" } }),
      );
      await say(parent.id, "a later idea");
      await say(fork.id, "Which port?");

      expect(sent.at(-1)!.text).toContain(RULE);
      expect(sent.at(-1)!.text).not.toContain("a later idea");
    });

    it("holds the parent's turns after a switch, before and after the fork's first turn", async () => {
      const { start, say, switchTo, sent, rig } = await open();
      const parent = await start("claude", RULE);
      const unused = await rig.threads.fork({ threadId: parent.id });
      await switchTo(unused.id, "codex");
      await say(unused.id, "Which port?");
      expect(sent.at(-1)!.text).toContain(RULE);

      const used = await rig.threads.fork({ threadId: parent.id });
      await say(used.id, "Try the other approach.");
      expect(sent.at(-1)).toMatchObject({
        resume: { fork: true },
        text: "Try the other approach.",
      });
      await switchTo(used.id, "codex");
      await say(used.id, "Which port?");
      expect(sent.at(-1)!.text).toContain(RULE);
      expect(sent.at(-1)!.text).toContain("Try the other approach.");
    });

    it("follows a fork of a fork back to the first thread", async () => {
      const { start, say, sent, rig } = await open(noFork);
      const first = await start("qwen", RULE);
      const second = await rig.threads.fork({ threadId: first.id });
      await say(second.id, "Use tabs.");
      const third = await rig.threads.fork({ threadId: second.id });
      await say(first.id, "a later idea");
      await say(third.id, "Which port?");

      const { text } = sent.at(-1)!;
      expect(text.indexOf(RULE)).toBeGreaterThan(-1);
      expect(text.indexOf("Use tabs.")).toBeGreaterThan(text.indexOf(RULE));
      expect(text).not.toContain("a later idea");
    });

    it("holds the turns of a chat without a project, and says its files stayed behind", async () => {
      const { start, say, sent, rig } = await open();
      const parent = await start("claude", RULE, null);
      const fork = await rig.threads.fork({ threadId: parent.id });
      await say(fork.id, "Which port?");

      expect(sent.at(-1)!.resume).toBeUndefined();
      expect(sent.at(-1)!.text).toContain(RULE);
      expect(sent.at(-1)!.text).toContain("files of those turns are not in this folder");
    });

    it("holds the parent's turns when the parent's session is gone, and says so truly", async () => {
      const { start, say, sent, rig, notices } = await open({
        adapterFactory: (_profile, replay) => ({
          profile: replay.profile,
          capabilities: () => replay.capabilities(),
          probe: () => replay.probe(),
          readQuota: () => replay.readQuota(),
          open: (options) =>
            options.resume === undefined ? replay.open(options) : Promise.reject(LOST),
        }),
      });
      const parent = await start("claude", RULE);
      const fork = await rig.threads.fork({ threadId: parent.id });
      const run = await say(fork.id, "Which port?");

      expect(run.status).toBe("completed");
      expect(sent.at(-1)!.text).toContain(RULE);
      expect(notices(run.id)).toEqual([
        "The earlier session could not be resumed, so a new one was started with the conversation so far.",
      ]);
    });

    it("says that it starts without the parent when that was deleted", async () => {
      const { start, say, sent, rig, notices } = await open(noFork);
      const parent = await start("qwen", RULE);
      const fork = await rig.threads.fork({ threadId: parent.id });
      await rig.threads.delete({ threadId: parent.id });
      const run = await say(fork.id, "Which port?");

      expect(sent.at(-1)!.text).toBe("Which port?");
      expect(notices(run.id)).toEqual([
        "The thread this was forked from was deleted, so this session starts without its messages.",
      ]);
    });
  });

  it("does not claim that the conversation was passed on when there was none", async () => {
    const lost = { on: false };
    const { start, say, rig, notices } = await open({
      adapterFactory: (_profile, replay) => ({
        profile: replay.profile,
        capabilities: () => replay.capabilities(),
        probe: () => replay.probe(),
        readQuota: () => replay.readQuota(),
        open: (options) =>
          options.resume !== undefined && lost.on ? Promise.reject(LOST) : replay.open(options),
      }),
    });
    const parent = await start("claude", "hello");
    const fork = await rig.threads.fork({ threadId: parent.id });
    await rig.threads.delete({ threadId: parent.id });
    lost.on = true;
    const run = await say(fork.id, "Which port?");

    expect(notices(run.id)).toEqual([
      "The earlier session could not be resumed, so a new one was started.",
      "The thread this was forked from was deleted, so this session starts without its messages.",
    ]);
  });
});
