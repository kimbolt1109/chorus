import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_BYTES, MEMORY_REREAD_MS } from "@/domain/teams/memoryCap.js";
import { EarlyRest, type EarlyRestFacts } from "@/domain/threads/earlyRest.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";

import { ALPHA, result, WAIT_MS } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

const MB = 1024 * 1024;
const MINUTE = 60_000;

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTeamHarnesses();
  removeTempDirs();
});

function chat(threadId: string, quietMinutes: number): EarlyRestFacts {
  return {
    threadId,
    lastActivityMs: Date.now() - quietMinutes * MINUTE,
    hasSession: true,
    busy: false,
    backgroundPending: 0,
    canResume: true,
    hasOpenRequest: false,
    hasStandingApproval: false,
  };
}

/** Two tasks for two agents, on a PC where every open chat and every agent takes 700 MB. */
async function startBeside(chats: EarlyRestFacts[], freeAtStart: number) {
  const { logger } = recordingLogger();
  const rested: string[] = [];
  const working = new Set<string>();
  let letGo = (): void => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const early = new EarlyRest({
    sessions: () => chats.filter(({ threadId }) => !rested.includes(threadId)),
    rest: async (threadId) => {
      rested.push(threadId);
      return true;
    },
    nowMs: Date.now,
    logger,
  });
  const askedToRest = vi.fn(early.restUntil.bind(early));
  const harness = createTeamHarness({
    memory: {
      freeBytes: () => freeAtStart + (rested.length - working.size) * AGENT_MEMORY_BYTES,
    },
    restQuietSessions: askedToRest,
    script: async (turn) => {
      const { role, taskId } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = ["one", "two"].map((id) => ({ ...ALPHA, id, area: [`${id}.txt`] }));
        return fencedBlock("chorus-plan", { summary: "Two", risks: [], tasks });
      }
      working.add(taskId!);
      await held;
      working.delete(taskId!);
      writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), "done\n");
      return result();
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship both",
    options: defaultTeamOptions({
      maxParallel: 2,
      reviewersPerTask: 0,
      requirePlanApproval: false,
    }),
  });
  const settle = async () => {
    letGo();
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
  };
  return { rested, working, askedToRest, settle };
}

describe("a run whose work waits for memory", () => {
  it("puts a chat that was quiet for 8 minutes to rest and starts the second worker", async () => {
    const { rested, working, settle } = await startBeside(
      [chat("just used", 1), chat("quiet", 8), chat("quiet too", 5)],
      2_500 * MB,
    );
    await vi.waitFor(() => expect(working.size).toBe(2), { timeout: MEMORY_REREAD_MS });
    expect(rested).toEqual(["quiet"]);
    await settle();
  });

  it("leaves every chat alone, and looks at no clock, while memory is plentiful", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const { rested, working, askedToRest, settle } = await startBeside(
      [chat("quiet", 8)],
      8_192 * MB,
    );
    await vi.waitFor(() => expect(working.size).toBe(2), { timeout: WAIT_MS });
    await settle();
    expect(askedToRest).not.toHaveBeenCalled();
    expect(rested).toEqual([]);
    expect(timers.mock.calls.filter(([, ms]) => ms === MEMORY_REREAD_MS)).toEqual([]);
  });
});
