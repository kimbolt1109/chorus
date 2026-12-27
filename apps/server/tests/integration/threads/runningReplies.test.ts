import type { Thread } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { outputKey } from "@/domain/streams/liveOutput.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import { createOpenReply, OPEN_TURN, REPLY_ID } from "@tests/support/openReply.js";

import { createConversationRig, type ConversationRig } from "./conversationRig.js";
import type { ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const FIRST = "The importer reads one file at a time.\n\n";
const BOTH = `${FIRST}It skips blank lines.\n\n`;

describe("a reply that is still being written", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A thread in the middle of a turn, with a reply that grows when the test says so. */
  async function begin(whileOpening: (rig: ThreadTestRig) => Promise<void> = async () => {}) {
    const reply = createOpenReply();
    let opened = 0;
    const made = await createConversationRig({
      scenarios: [OPEN_TURN],
      capabilities: { qwen: { supportsFork: false } },
      adapterFactory: (_profile, replay) => {
        const adapter = reply.wrap(replay);
        return {
          ...adapter,
          open: async (options) => {
            opened += 1;
            if (opened > 1) await whileOpening(made.rig);
            return adapter.open(options);
          },
        };
      },
    });
    rigs.push(made);
    const { rig, projectId } = made;
    const thread = await rig.threads.create({
      projectId,
      profileId: "qwen",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
      message: { text: "build the importer", attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "waiting", WAIT_MS);
    const items = () => made.itemsOf(rig.store.getThread(thread.id)!.lastRunId!);
    const saved = () => {
      const item = items().find(({ id }) => id === REPLY_ID);
      return item?.type === "assistant_message" ? item.text : null;
    };
    const until = (check: () => boolean) => rig.waitFor(check, WAIT_MS);
    const settleWrites = async (mark: string) => {
      reply.mark(mark);
      await until(() => items().some(({ id }) => id === mark));
    };
    return { ...made, reply, thread, saved, until, settleWrites };
  }

  /** What somebody who joins the reply's stream now goes on to read. */
  function follow(rig: ThreadTestRig, thread: Thread) {
    const seen = { text: "", ended: false };
    rig.liveOutput.subscribe(outputKey(thread.id, REPLY_ID), {
      write: (mode, text) => {
        seen.text = mode === "replace" ? text : seen.text + text;
      },
      end: () => {
        seen.ended = true;
      },
    });
    return seen;
  }

  it("is told to a fork up to what it says when the fork's session has opened", async () => {
    const made = await begin(async (rig) => {
      made.reply.write(BOTH);
      await rig.waitFor(() => follow(rig, made.thread).text === BOTH, WAIT_MS);
    });
    const { rig, reply, thread, saved, until, say, sent } = made;
    reply.write(FIRST);
    await until(() => saved() === FIRST);

    const fork = await rig.threads.fork({ threadId: thread.id });
    await say(fork.id, "Which lines?");

    expect(sent.at(-1)!.text).toContain("It skips blank lines.");
  });

  it("keeps back from forks and readers what its own readers do not see yet", async () => {
    const { rig, reply, thread, saved, until, settleWrites, start, say, sent } = await begin();
    reply.write(FIRST);
    await until(() => saved() === FIRST);
    // From here on the reply shows nothing more before its end.
    rig.projects.updatePreferences({ patch: { streaming: "turn" } });
    reply.write(BOTH);
    await settleWrites("written");
    const reader = follow(rig, thread);

    const unrelated = await start("qwen", "What is a port?");
    await say((await rig.threads.fork({ threadId: unrelated.id })).id, "Which one?");
    expect([reader.text, saved()]).toEqual([FIRST, FIRST]);

    await say((await rig.threads.fork({ threadId: thread.id })).id, "Which lines?");
    expect(sent.at(-1)!.text).toContain("reads one file at a time");
    expect(sent.at(-1)!.text).not.toContain("It skips blank lines.");
    expect([reader.text, saved()]).toEqual([FIRST, FIRST]);
  });

  it("is not saved again for a fork that has the conversation from its CLI", async () => {
    const { rig, reply, thread, saved, until, start, say, switchTo } = await begin();
    reply.write(FIRST);
    await until(() => saved() === FIRST);
    reply.write(BOTH);
    await until(() => follow(rig, thread).text === BOTH);

    const other = await start("codex", "What is a port?");
    const fork = await rig.threads.fork({ threadId: other.id });
    await say(fork.id, "Which one?");
    expect(saved()).toBe(FIRST);
    await switchTo(fork.id, "claude");
    await say(fork.id, "And now?");
    expect(saved()).toBe(FIRST);
  });
});
