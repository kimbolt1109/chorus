import process from "node:process";

import { afterEach, describe, expect, it } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

const MINUTE = 60_000;
const START = Date.parse("2026-12-27T10:00:00.000Z");

const ALLOW_WRITES = {
  type: "addRules",
  rules: [{ toolName: "Write" }],
  behavior: "allow",
  destination: "session",
};

const rigs: ThreadTestRig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.close();
  removeTempDirs();
});

/** Chats on one PC, each with a scripted Claude, and a clock and free memory set by the test. */
async function setUp() {
  const pc = { nowMs: START, isShort: false };
  const clis: ScriptedClaude[] = [];
  let sequence = 0;
  const rig = createThreadTestRig({
    clock: () => new Date(pc.nowMs).toISOString(),
    isMemoryShort: () => pc.isShort,
    adapterFactory: (profile, replay) =>
      profile.id !== "claude"
        ? replay
        : createClaudeAdapter(
            { ...profile, binaryPath: process.execPath },
            depsStub({
              dataDir: createTempDir("chorus-claude-"),
              newId: () => `control-${(sequence += 1)}`,
              spawn: () => {
                const cli = new ScriptedClaude();
                clis.push(cli);
                return cli;
              },
            }),
          ),
  });
  rigs.push(rig);
  const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });

  /** Opens a chat and ends its first turn, unless `during` leaves something open. */
  const openChat = async (during?: (cli: ScriptedClaude, threadId: string) => Promise<void>) => {
    const opened = clis.length;
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "haiku" },
      mode: "ask",
      worktree: null,
      message: { text: "hello", attachments: [] },
    });
    await rig.waitFor(() => clis[opened]?.prompts() === 1);
    const cli = clis[opened]!;
    cli.init();
    await during?.(cli, thread.id);
    cli.endTurn("Hi.");
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    return thread.id;
  };
  const isOpen = (threadId: string) =>
    rig.threads.listActiveSessions().some(({ id }) => id === threadId);
  const sweepAfter = async (minutes: number) => {
    pc.nowMs += minutes * MINUTE;
    await rig.threads.sweepLifecycle();
  };
  return { rig, pc, clis, openChat, isOpen, sweepAfter };
}

describe("the sweep while the PC is short of memory", () => {
  it("rests a chat that was quiet for two minutes, and says so in one log line", async () => {
    const { rig, pc, openChat, isOpen, sweepAfter } = await setUp();
    const chat = await openChat();
    pc.isShort = true;

    await sweepAfter(1);
    expect(isOpen(chat)).toBe(true);
    await sweepAfter(1);
    expect(isOpen(chat)).toBe(false);
    const lines = rig.logs.filter(({ message }) => message.includes("to rest early"));
    expect(lines).toHaveLength(1);
  });

  it("rests nothing before its time while there is memory", async () => {
    const { openChat, isOpen, sweepAfter } = await setUp();
    const chat = await openChat();
    await sweepAfter(4);
    expect(isOpen(chat)).toBe(true);
  });

  it("keeps a chat in which the owner allowed something for the whole session", async () => {
    const { rig, pc, openChat, isOpen, sweepAfter } = await setUp();
    const allowing = (optionId: string) => async (cli: ScriptedClaude, threadId: string) => {
      cli.startAgent("task-1", "agent-1");
      cli.askToWrite("task-1", "agent-1", "ask-1", [ALLOW_WRITES]);
      await rig.waitFor(() => rig.store.getRequest(threadId, "ask-1")?.status === "open");
      const decision = { type: "option" as const, optionId };
      await rig.threads.respond({ threadId, requestId: "ask-1", decision });
      cli.writeDone("agent-1");
      cli.endAgent("task-1", "agent-1", "completed");
    };
    const always = await openChat(allowing("allow_always"));
    const once = await openChat(allowing("allow_once"));
    pc.isShort = true;

    await sweepAfter(3);
    expect([isOpen(always), isOpen(once)]).toEqual([true, false]);
    // Its usual time is not changed by that.
    await sweepAfter(10);
    expect(isOpen(always)).toBe(false);
  });
});
