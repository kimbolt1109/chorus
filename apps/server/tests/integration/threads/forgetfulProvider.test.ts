import { afterEach, describe, expect, it, vi } from "vitest";

import { quotedLength } from "@/lib/commandLine.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  createConversationRig,
  type ConversationRig,
  type ConversationRigOptions,
} from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

const LIMIT = 30_000;
const FORGETS = {
  supportsResume: false,
  supportsFork: false,
  forgetsBetweenTurns: true,
  turnTextLimit: LIMIT,
};

const rigs: ConversationRig[] = [];

async function forgetful(options: ConversationRigOptions = {}): Promise<ConversationRig> {
  const made = await createConversationRig({
    ...options,
    capabilities: { claude: FORGETS },
    scenarios: [
      {
        id: "pomelo",
        title: "Pomelo",
        match: "^remember",
        steps: [{ type: "text", text: "I will remember pomelo." }],
      },
      {
        id: "long",
        title: "Long",
        match: "^long story",
        steps: [{ type: "text", text: `It "ends" in C:\\work\\. ${'"\\'.repeat(3_000)}` }],
      },
      {
        id: "asks",
        title: "Asks before it goes on",
        match: "build the page$",
        steps: [
          { type: "text", text: "I will use port 80." },
          {
            type: "question",
            title: "Go on?",
            questions: [
              {
                id: "go",
                prompt: "Go on?",
                choices: ["yes"],
                multiSelect: false,
                allowFreeText: false,
              },
            ],
          },
        ],
      },
    ],
  });
  rigs.push(made);
  return made;
}

describe("a CLI that forgets the conversation after every turn", () => {
  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  it("is told it again with each message", async () => {
    const { start, say, sent } = await forgetful();
    const thread = await start("claude", "remember the word pomelo");
    await say(thread.id, "what was the word?");
    await say(thread.id, "and once more?");

    expect(sent.map(({ text }) => text)[0]).toBe("remember the word pomelo");
    expect(sent).toHaveLength(3);
    for (const { text } of sent.slice(1)) {
      expect(text).toContain("remember the word pomelo");
      expect(text).toContain("I will remember pomelo.");
    }
    expect(sent[2]!.text).toContain("what was the word?");
    expect(sent[2]!.text.endsWith("\n\nand once more?")).toBe(true);
  });

  it("is told it in a team thread as well", async () => {
    const { rig, projectId, say, sent } = await forgetful();
    const worker = await rig.threads.createTeamThread({
      projectId,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Worker",
      worktree: null,
      team: { runId: "team-1", taskId: "task-1", role: "worker" },
    });
    await say(worker.id, "remember the word pomelo");
    await say(worker.id, "the review found a mistake");
    expect(sent[1]!.text).toContain("remember the word pomelo");
  });

  it("is told of a message that went ahead of one waiting in the queue", async () => {
    const { rig, start, sent } = await forgetful();
    const thread = await start("claude", "remember the word pomelo");
    const send = (text: string, delivery: "queue" | "interrupt") =>
      rig.threads.send({ threadId: thread.id, text, attachments: [], delivery });
    await send("build the page", "queue");
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "waiting", 30_000);
    const { runId } = await send("then write the notes", "queue");
    await send("STOP. Use port 4173, never 80.", "interrupt");
    await rig.waitFor(() => rig.store.getRun(runId)?.status === "completed", 30_000);

    expect(sent).toHaveLength(4);
    expect(sent[2]!.text.endsWith("\n\nSTOP. Use port 4173, never 80.")).toBe(true);
    const { text } = sent[3]!;
    expect(text.endsWith("\n\nthen write the notes")).toBe(true);
    expect(text.indexOf('"STOP. Use port 4173')).toBeGreaterThan(text.indexOf('"build the page"'));
    // The turn that was stopped is not the last one any more.
    expect(text).not.toContain("\n\nState of the work");
  });

  it.each([100, 14_000, 25_000, 29_000])(
    "gets a message of %i characters whole, and as much of the talk as still fits",
    async (length) => {
      const { start, say, sent } = await forgetful();
      const thread = await start("claude", "remember the word pomelo");
      await say(thread.id, "long story");
      const message = `do this: ${"x".repeat(length)}`;
      await say(thread.id, message);

      const { text } = sent.at(-1)!;
      expect(text.endsWith(message)).toBe(true);
      expect(quotedLength(text)).toBeLessThanOrEqual(LIMIT);
      if (length <= 25_000) expect(text).toContain("remember the word pomelo");
    },
  );

  it("is told that earlier messages are missing when the message leaves them no room", async () => {
    const { start, say, sent } = await forgetful();
    const thread = await start("claude", "remember the word pomelo");
    await say(thread.id, "x".repeat(29_800));
    expect(sent[1]!.text).toMatch(/^Earlier messages of this thread did not fit/);
    expect(quotedLength(sent[1]!.text)).toBeLessThanOrEqual(LIMIT);

    const tooLong = "x".repeat(29_990);
    await say(thread.id, tooLong);
    expect(sent[2]!.text).toBe(tooLong);
  });

  it("gets a long message without the note on a restore, which waits for one with room", async () => {
    const { rig, start, say, sent } = await forgetful({ inGit: true });
    const thread = await start("claude", "remember the word pomelo");
    const run = await say(thread.id, "add a page");
    await rig.threads.revert({ threadId: thread.id, runId: run.id });

    const long = "x".repeat(29_850);
    await say(thread.id, long);
    expect(sent.at(-1)!.text.endsWith(`\n\n${long}`)).toBe(true);
    expect(sent.at(-1)!.text).not.toContain("The owner put the files back");
    expect(quotedLength(sent.at(-1)!.text)).toBeLessThanOrEqual(LIMIT);
    await say(thread.id, "is the page there?");
    expect(sent.at(-1)!.text).toMatch(/^The owner put the files back to their state before turn 2/);
    await say(thread.id, "and now?");
    expect(sent.at(-1)!.text).not.toMatch(/^The owner put the files back/);
  });
});
