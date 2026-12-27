import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamTaskStatus } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_MEMORY_BYTES,
  MEMORY_REREAD_MS,
  MEMORY_RESERVE_BYTES,
} from "@/domain/teams/memoryCap.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, PASS, result, WAIT_MS } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** One task on a PC with room for one more agent and a limit of three. */
async function startOnShortMemory(
  planned: object,
  onWorker: (turn: RecordedTurn, seen: string[]) => void | Promise<void> = () => undefined,
  restQuietSessions?: ThreadServicePort["restQuietSessions"],
) {
  let open = 0;
  const seen = { mostOpen: 0, workers: [] as string[], statuses: new Set<TeamTaskStatus>() };
  const harness = createTeamHarness({
    memory: { freeBytes: () => MEMORY_RESERVE_BYTES + 2 * AGENT_MEMORY_BYTES - 1 },
    restQuietSessions,
    script: async (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = [{ ...ALPHA, ...planned }];
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
      }
      open += 1;
      seen.mostOpen = Math.max(seen.mostOpen, open);
      try {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (role === "judge") {
          return fencedBlock("chorus-judge", { winner: "B", reasons: "Better", synthesis: "Go" });
        }
        if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
        const label = turn.thread.title.split(":")[0]!;
        await onWorker(turn, seen.workers);
        seen.workers.push(label);
        if (turn.thread.mode !== "plan") {
          writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), `${label}\n`);
        }
        return result();
      } finally {
        open -= 1;
      }
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({
      maxParallel: 3,
      reviewersPerTask: 1,
      requirePlanApproval: false,
    }),
  });
  harness.rig.hub.subscribe(`team:${run.id}`, null, {
    send: () => {
      for (const task of harness.rig.store.listTeamTasks(run.id)) seen.statuses.add(task.status);
    },
  });
  const settle = () =>
    harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
  return { harness, run, seen, settle };
}

describe("a task with several workers when memory has room for one", () => {
  it("runs the attempts one after another, from folders that were all made first", async () => {
    const bases: string[][] = [];
    const { harness, run, seen, settle } = await startOnShortMemory(
      { topology: "best_of_n", n: 3 },
      () => {
        const attempts = harness.createdThreads.filter((t) => t.title.startsWith("Attempt"));
        bases.push(attempts.map((thread) => thread.worktree!.baseRef));
      },
    );
    const done = await settle();

    expect(seen.workers).toEqual(["Attempt A", "Attempt B"]);
    expect(seen.mostOpen).toBe(1);
    expect(bases[0]).toHaveLength(2);
    expect(new Set(bases.flat()).size).toBe(1);
    expect(seen.statuses).not.toContain("escalated");
    expect(harness.repo.git("show", `${done.integrationBranch}:alpha.txt`)).toBe("Attempt B");
    expect(harness.rig.store.listTeamTasks(run.id)[0]!.status).toBe("merged");
  });

  it("runs a debate the same way", async () => {
    const { seen, settle } = await startOnShortMemory({ topology: "debate" });
    await settle();
    expect(seen.workers.slice(0, 2)).toEqual(["Proposal A", "Proposal B"]);
    expect(seen.mostOpen).toBe(1);
    expect(seen.statuses).not.toContain("escalated");
  });

  it("runs them all the same when putting quiet chats to rest fails", async () => {
    const rest = vi.fn(() => Promise.reject(new Error("the CLI does not answer")));
    const { seen, settle } = await startOnShortMemory(
      { topology: "best_of_n", n: 2 },
      undefined,
      rest,
    );
    await settle();
    expect(rest).toHaveBeenCalled();
    expect(seen.workers).toEqual(["Attempt A", "Attempt B"]);
    expect(seen.mostOpen).toBe(1);
  });

  it("starts no further attempt once the run is cancelled, and leaves no folder behind", async () => {
    let cancelled: Promise<unknown> | null = null;
    const { harness, run, seen } = await startOnShortMemory({ topology: "best_of_n", n: 2 }, () => {
      cancelled = harness.service.cancel({ runId: run.id });
    });
    await harness.waitForRun(run.id, (r) => r.status === "cancelled", WAIT_MS);
    await cancelled;
    await harness.service.shutdown();

    expect(seen.workers).toEqual(["Attempt A"]);
    const folders = harness.createdThreads.flatMap((t) => (t.worktree ? [t.worktree.path] : []));
    expect(folders).toHaveLength(2);
    expect(folders.filter((folder) => existsSync(folder))).toEqual([]);
  });
});

describe("a task that waits for memory", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts within half a minute of memory coming back, although nothing else happens", async () => {
    let room = 0;
    let letGo = (): void => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const started: string[] = [];
    const harness = createTeamHarness({
      memory: { freeBytes: () => MEMORY_RESERVE_BYTES + room * AGENT_MEMORY_BYTES },
      script: async (turn) => {
        const { role, taskId } = turn.thread.team!;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "Done.";
          const tasks = ["one", "two"].map((id) => ({ ...ALPHA, id, area: [`${id}.txt`] }));
          return fencedBlock("chorus-plan", { summary: "Two", risks: [], tasks });
        }
        started.push(taskId!);
        writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), "done\n");
        await held;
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
    await vi.waitFor(() => expect(started).toEqual(["one"]), { timeout: WAIT_MS });

    // The next look at free memory is set by the pass that this wakes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    harness.service.notifyQuotaUpdated();
    room = 5;
    expect(started).toEqual(["one"]);
    vi.advanceTimersByTime(MEMORY_REREAD_MS);
    await vi.waitFor(() => expect(started).toEqual(["one", "two"]), { timeout: 20_000 });

    letGo();
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
  });
});
