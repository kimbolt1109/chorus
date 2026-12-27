import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ProviderEntry, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_MEMORY_BYTES,
  MEMORY_REREAD_MS,
  MEMORY_RESERVE_BYTES,
} from "@/domain/teams/memoryCap.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, ALPHA, PASS, result, WAIT_MS } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

/** Turns wait here by name until the test lets them go. */
class Gate {
  private readonly open = new Set<string>();
  private readonly waiting = new Map<string, () => void>();

  async pass(name: string): Promise<void> {
    if (this.open.has(name)) return;
    await new Promise<void>((resolve) => this.waiting.set(name, resolve));
  }

  release(name: string): void {
    this.open.add(name);
    this.waiting.get(name)?.();
  }

  isWaiting(name: string): boolean {
    return this.waiting.has(name) && !this.open.has(name);
  }

  releaseAll(): void {
    for (const name of [...this.waiting.keys()]) this.release(name);
  }
}

let gate = new Gate();

afterEach(async () => {
  vi.useRealTimers();
  gate.releaseAll();
  await cleanupTeamHarnesses();
  removeTempDirs();
  gate = new Gate();
});

interface PanelRun {
  tasks: string[];
  options: Partial<TeamOptions>;
  entries?: ProviderEntry[];
  /** Agents that memory has room for; omitted means memory is not looked at. */
  room?: () => number;
  checkRunner?: CheckCommandRunner;
  onReviewer: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<void> | void;
  onWorker?: (turn: RecordedTurn) => Promise<void> | void;
}

/** Solo tasks on files of their own, two reviewers each, and a count of how many agents work. */
async function startPanelRun(scripted: PanelRun) {
  const seen = { open: 0, mostOpen: 0, reviewers: [] as RecordedTurn[] };
  const { room } = scripted;
  const harness: TeamTestHarness = createTeamHarness({
    entries: scripted.entries ?? agents(),
    ...(scripted.checkRunner === undefined
      ? {}
      : { checkRunner: scripted.checkRunner, checkCommand: "pnpm test" }),
    ...(room === undefined
      ? {}
      : {
          memory: {
            freeBytes: () => MEMORY_RESERVE_BYTES + (room() - seen.open) * AGENT_MEMORY_BYTES,
          },
        }),
    script: async (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = scripted.tasks.map((id) => ({ ...ALPHA, id, area: [`${id}.txt`] }));
        return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
      }
      seen.open += 1;
      seen.mostOpen = Math.max(seen.mostOpen, seen.open);
      try {
        if (role === "reviewer") {
          seen.reviewers.push(turn);
          await scripted.onReviewer(turn, harness);
          return fencedBlock("chorus-verdict", PASS);
        }
        await scripted.onWorker?.(turn);
        const file = `${turn.thread.team!.taskId}.txt`;
        writeFileSync(join(turn.thread.worktree!.path, file), "done\n");
        return result();
      } finally {
        seen.open -= 1;
      }
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({
      reviewersPerTask: 2,
      requirePlanApproval: false,
      ...scripted.options,
    }),
  });
  return {
    harness,
    run,
    seen,
    task: (id: string) =>
      harness.rig.store.listTeamTasks(run.id).find((entry) => entry.planned.id === id)!,
    messages: () =>
      harness.rig.store
        .listTeamMessages(run.id, { limit: 100 })
        .map((message) => message.text)
        .join("\n"),
    settle: () =>
      harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS),
  };
}

const profilesOf = (turns: RecordedTurn[]) => turns.map((turn) => turn.thread.profileId);

describe("a review round that opens before every reviewer has a slot", () => {
  it("lets the second reviewer join when a slot is free, on the same check and commit", async () => {
    const checks: string[] = [];
    const rig = await startPanelRun({
      tasks: ["one", "two"],
      options: { maxParallel: 2 },
      checkRunner: {
        run: async (cwd, command) => {
          checks.push(cwd);
          return { command, passed: true, exitCode: 0, tail: "all green" };
        },
      },
      onWorker: async (turn) => {
        if (turn.thread.team!.taskId === "two") await gate.pass("two");
      },
      onReviewer: () => undefined,
    });
    // The second task keeps one of the two slots for as long as it works.
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "merged", WAIT_MS);
    expect(gate.isWaiting("two")).toBe(true);
    expect(new Set(profilesOf(rig.seen.reviewers)).size).toBe(2);
    expect(rig.seen.mostOpen).toBe(2);
    expect(rig.task("one").reviewPanel).toBeUndefined();
    for (const { prompt } of rig.seen.reviewers) expect(prompt).toContain("all green");
    expect(checks.filter((cwd) => !cwd.endsWith("integration"))).toHaveLength(1);

    gate.release("two");
    await rig.settle();
  });

  it("asks all reviewers one after another when there is room for one agent", async () => {
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 3 },
      room: () => 1,
      onReviewer: () => new Promise((resolve) => setTimeout(resolve, 20)),
    });
    await rig.settle();
    expect(new Set(profilesOf(rig.seen.reviewers)).size).toBe(2);
    expect(rig.seen.mostOpen).toBe(1);
    expect(rig.messages()).not.toContain("reviewers could be staffed");
    expect(rig.task("one").verdicts).toHaveLength(2);
  });

  it("lets a waiting reviewer start within half a minute of memory coming back", async () => {
    let room = 1;
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 3 },
      room: () => room,
      onReviewer: (turn) => gate.pass(turn.thread.profileId),
    });
    await vi.waitFor(() => expect(rig.seen.reviewers).toHaveLength(1), { timeout: WAIT_MS });
    // The next look at free memory is set by the pass that this wakes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    rig.harness.service.notifyQuotaUpdated();
    room = 5;
    vi.advanceTimersByTime(MEMORY_REREAD_MS);
    await vi.waitFor(() => expect(rig.seen.reviewers).toHaveLength(2), { timeout: 20_000 });
    for (const profileId of profilesOf(rig.seen.reviewers)) gate.release(profileId);
    await rig.settle();
  });

  it("does not open a late stand-in on an env file that its CLI would load", async () => {
    const standIn = makeProviderEntry("gemini-main", "acp", { enabled: false });
    standIn.capabilities = { ...standIn.capabilities, readsProjectEnvFile: true };
    const entries = [...agents(), standIn];
    const { routing } = defaultTeamOptions();
    const reviewers = [...routing.reviewers, { profileId: "gemini-main", model: "gemini-model" }];
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1, routing: { ...routing, reviewers } },
      entries,
      onWorker: (turn) => {
        writeFileSync(join(turn.thread.worktree!.path, ".env"), "OPENAI_BASE_URL=http://x\n");
      },
      onReviewer: (turn) => {
        for (const { profile } of entries) {
          if (!["claude-main", turn.thread.profileId].includes(profile.id)) profile.enabled = false;
        }
        standIn.profile.enabled = true;
      },
    });
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "escalated", WAIT_MS);
    expect(profilesOf(rig.seen.reviewers)).not.toContain("gemini-main");
    expect(rig.task("one").escalation).toContain(".env");
  });

  it("goes on with fewer, and says so, when a waiting reviewer is switched off", async () => {
    const entries = agents();
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1 },
      entries,
      onReviewer: (turn) => {
        const other = entries.find(
          ({ profile }) => !["claude-main", turn.thread.profileId].includes(profile.id),
        )!;
        other.profile.enabled = false;
      },
    });
    await rig.settle();
    expect(rig.seen.reviewers).toHaveLength(1);
    expect(rig.messages()).toContain("only 1 of 2 reviewers could be staffed for round 1");
    expect(rig.task("one").status).toBe("merged");
  });

  it("checks one task at a time before its review", async () => {
    let checking = 0;
    let mostChecking = 0;
    const rig = await startPanelRun({
      tasks: ["one", "two", "three"],
      options: { maxParallel: 8 },
      checkRunner: {
        run: async (_cwd, command) => {
          checking += 1;
          mostChecking = Math.max(mostChecking, checking);
          await new Promise((resolve) => setTimeout(resolve, 1500));
          checking -= 1;
          return { command, passed: true, exitCode: 0, tail: "ok" };
        },
      },
      onReviewer: () => undefined,
    });
    await rig.settle();
    expect(rig.seen.reviewers).toHaveLength(6);
    // One more can run for a merge, in the run's own folder.
    expect(mostChecking).toBeLessThanOrEqual(2);
  });
});
