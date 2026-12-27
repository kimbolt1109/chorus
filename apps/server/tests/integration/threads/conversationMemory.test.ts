import { existsSync } from "node:fs";
import { join } from "node:path";

import { ProviderError, type AdapterEvent, type ProviderAdapter } from "@chorus/core";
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

const BETA: ReplayScenario = {
  id: "beta",
  title: "Adds a file",
  match: "add beta$",
  steps: [
    { type: "file_change", path: "beta.txt", content: "beta\n" },
    { type: "text", text: "I created beta.txt." },
  ],
};

/** Stays in its turn until somebody answers. */
const ASKS: ReplayScenario = {
  id: "asks",
  title: "Asks before it goes on",
  match: "^build",
  steps: [
    { type: "text", text: "Working on it." },
    {
      type: "question",
      title: "Go on?",
      questions: [
        { id: "go", prompt: "Go on?", choices: ["yes"], multiSelect: false, allowFreeText: false },
      ],
    },
  ],
};

/** Has written a second paragraph of a reply, not all of which is saved, when it asks. */
const midReply = (replay: ProviderAdapter): ProviderAdapter => ({
  profile: replay.profile,
  capabilities: () => replay.capabilities(),
  probe: () => replay.probe(),
  readQuota: () => replay.readQuota(),
  open: async (options) => {
    const session = await replay.open(options);
    const { events } = session;
    const more = async function* (): AsyncGenerator<AdapterEvent> {
      for await (const event of events) {
        if (event.type === "request.opened") {
          const item = { id: "half", type: "assistant_message", status: "running" } as const;
          const first = "The importer reads one file at a time.\n\n";
          for (const text of [first, `${first}It skips blank lines.\n\n`]) {
            yield { type: "item.updated", item: { ...item, text, streaming: true } };
          }
        }
        yield event;
      }
    };
    return Object.defineProperty(session, "events", { value: more() });
  },
});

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
      expect(told.text).toContain("Changed files, newest first: importer.ts");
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

    it("says that the parent is still at work when it was forked during a turn", async () => {
      const { start, say, sent, rig } = await open({ ...noFork, scenarios: [ASKS] });
      const parent = await start("qwen", RULE);
      await rig.threads.send({
        threadId: parent.id,
        text: "build the importer",
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => rig.store.getThread(parent.id)?.status === "waiting", 30_000);
      const fork = await rig.threads.fork({ threadId: parent.id });
      await say(fork.id, "Which port?");

      expect(rig.store.getThread(parent.id)?.status).toBe("waiting");
      expect(sent.at(-1)!.text).toContain("its agent may still be changing files");
      expect(sent.at(-1)!.text).not.toContain("stopped");
    });

    it("holds all that the parent has said so far in the reply it is still writing", async () => {
      const { rig, say, sent, projectId } = await open({
        ...noFork,
        scenarios: [ASKS],
        adapterFactory: (_profile, replay) => midReply(replay),
      });
      const parent = await rig.threads.create({
        projectId,
        profileId: "qwen",
        model: { model: "replay-fast" },
        mode: "full",
        worktree: null,
        message: { text: "build the importer", attachments: [] },
      });
      await rig.waitFor(() => rig.store.getThread(parent.id)?.status === "waiting", 30_000);
      const fork = await rig.threads.fork({ threadId: parent.id });
      const forkOfFork = await rig.threads.fork({ threadId: fork.id });
      await say(forkOfFork.id, "Which lines?");
      expect(sent.at(-1)!.text).toContain("It skips blank lines.");

      await say(fork.id, "Which files?");
      expect(sent.at(-1)!.text).toContain("It skips blank lines.");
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
      const { start, say, sent, rig } = await open({ scenarios: [BETA] });
      const parent = await start("claude", RULE, null);
      await say(parent.id, "add beta");
      const fork = await rig.threads.fork({ threadId: parent.id });
      await say(fork.id, "Which port?");

      expect(sent.at(-1)!.resume).toBeUndefined();
      expect(sent.at(-1)!.text).toContain(RULE);
      expect(sent.at(-1)!.text).toContain("files of those turns are not in this folder");
      expect(sent.at(-1)!.text).toContain("I created beta.txt.");
      expect(sent.at(-1)!.text).not.toContain("Changed files");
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

  describe("after the files were put back", () => {
    const NOTE =
      /^The owner put the files back to their state before turn 2, which began "add beta"\. Commits were not undone\./;

    async function reverted() {
      const made = await open({ scenarios: [BETA], inGit: true });
      const { start, say, rig, dir } = made;
      const thread = await start("claude", "say hello");
      const run = await say(thread.id, "add beta");
      expect(existsSync(join(dir, "beta.txt"))).toBe(true);
      await rig.threads.revert({ threadId: thread.id, runId: run.id });
      expect(existsSync(join(dir, "beta.txt"))).toBe(false);
      return { ...made, thread, run };
    }

    it("says so in the thread, and once to the session that made the changes", async () => {
      const { say, sent, rig, notices, thread, run } = await reverted();
      expect(notices(run.id)).toEqual([
        expect.stringMatching(
          /^Files were put back to their state before turn 2\. Commits were not undone\. A copy .+ is in commit \w{12}\./,
        ),
      ]);

      const next = await say(thread.id, "now use beta");
      expect(sent.at(-1)!.text).toMatch(NOTE);
      expect(sent.at(-1)!.text.endsWith("\n\nnow use beta")).toBe(true);
      expect(rig.store.getRun(next.id)!.input.text).toBe("now use beta");

      await say(thread.id, "and now?");
      expect(sent.at(-1)!.text).toBe("and now?");
    });

    it("waits with telling it while the message is a command of the CLI", async () => {
      const { say, sent, thread } = await reverted();
      await say(thread.id, "/compact");
      expect(sent.at(-1)!.text).toBe("/compact");
      await say(thread.id, "/home/me is my folder");
      expect(sent.at(-1)!.text).toMatch(NOTE);
    });

    it("still tells it after a message that never reached the session", async () => {
      const { say, sent, refuseNext, thread } = await reverted();
      refuseNext();
      expect((await say(thread.id, "lost on the way")).status).toBe("failed");
      await say(thread.id, "now use beta");
      expect(sent.at(-1)!.text).toMatch(NOTE);
    });

    it("sends no half of an emoji, which a CLI may never answer", async () => {
      const { say, sent, rig, thread } = await reverted();
      const launch = await say(thread.id, `${"add the launch page".padEnd(78, "!")}🚀 now`);
      await rig.threads.revert({ threadId: thread.id, runId: launch.id });
      await say(thread.id, "try again");
      expect(sent.at(-1)!.text).toMatch(/^The owner put the files back .*add the launch page!+…"/);
      expect(sent.at(-1)!.text).not.toMatch(/\p{Cs}/u);

      const stored = rig.store.getThread(thread.id)!;
      rig.store.transaction((tx) => tx.putThread({ ...stored, pendingNote: "began \ud83d…" }));
      expect((await say(thread.id, "and now?")).status).toBe("completed");
      expect(sent.at(-1)!.text).toBe("began \ufffd…\n\nand now?");
      await say(thread.id, "good");
      expect(sent.at(-1)!.text).toBe("good");
    });

    it("tells a fork of the thread, which works in the same files", async () => {
      const { say, sent, rig, thread } = await reverted();
      const fork = await rig.threads.fork({ threadId: thread.id });
      await say(fork.id, "now use beta");
      expect(sent.at(-1)).toMatchObject({ resume: { fork: true } });
      expect(sent.at(-1)!.text).toMatch(NOTE);
    });

    it("marks the undone turns for the next provider", async () => {
      const { say, switchTo, sent, thread } = await reverted();
      await say(thread.id, "something else");
      await switchTo(thread.id, "codex");
      await say(thread.id, "is beta there?");

      expect(sent.at(-1)!.text).not.toContain("Changed files");
      const [, json = "[]"] = sent.at(-1)!.text.split("\n\n");
      const told = JSON.parse(json) as Array<{ text: string; note?: string }>;
      expect(told.filter(({ note }) => note !== undefined)).toEqual([
        {
          role: "user",
          text: "add beta",
          note: "The files were later put back to their state before this turn; commits were not undone.",
        },
      ]);
    });

    it("marks every turn after the one the files went back to", async () => {
      const { start, say, switchTo, sent, rig, itemsOf } = await open({
        scenarios: [BETA],
        inGit: true,
      });
      const thread = await start("claude", "say hello");
      const middle = await say(thread.id, "please add beta");
      const last = await say(thread.id, "remove it and then add beta");
      await rig.threads.revert({ threadId: thread.id, runId: middle.id });
      expect(itemsOf(last.id).at(-1)).toMatchObject({ type: "notice" });
      await switchTo(thread.id, "codex");
      await say(thread.id, "is beta there?");

      expect(sent.at(-1)!.text).not.toContain("Changed files");
      const parts = sent.at(-1)!.text.split("\n\n");
      const json = parts.find((part) => part.startsWith("[{")) ?? "[]";
      const told = JSON.parse(json) as Array<{ role: string; text: string; note?: string }>;
      const put = expect.stringContaining("put back") as string;
      expect(told.filter(({ role }) => role === "user")).toEqual([
        { role: "user", text: "say hello" },
        { role: "user", text: "please add beta", note: put },
        { role: "user", text: "remove it and then add beta", note: put },
      ]);
    });

    it("marks them also when the same request was sent again right after", async () => {
      const { say, switchTo, sent, thread } = await reverted();
      await say(thread.id, "add beta");
      await switchTo(thread.id, "codex");
      await say(thread.id, "is beta there?");

      const [, json = "[]"] = sent.at(-1)!.text.split("\n\n");
      const told = JSON.parse(json) as Array<{ role: string; text: string; note?: string }>;
      expect(told.filter(({ role }) => role === "user").slice(1)).toEqual([
        { role: "user", text: "add beta", note: expect.stringContaining("put back") as string },
        { role: "user", text: "add beta" },
      ]);
      expect(sent.at(-1)!.text).toContain("Changed files, newest first: beta.txt");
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
