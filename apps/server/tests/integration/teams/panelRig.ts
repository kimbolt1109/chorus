import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ProviderEntry, TeamOptions } from "@chorus/core";

import { AGENT_MEMORY_BYTES, MEMORY_RESERVE_BYTES } from "@/domain/teams/memoryCap.js";
import type { CheckCommandRunner, HandoffRecorderPort } from "@/domain/teams/teamPorts.js";
import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";

import { agents, ALPHA, PASS, result, WAIT_MS } from "./retryRig.js";
import {
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

/** Turns wait here by name until the test lets them go. */
export class Gate {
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

export interface PanelRun {
  /** Ids, or tasks that differ from a solo one in more than that. */
  tasks: Array<string | { id: string; dependsOn?: string[] }>;
  options: Partial<TeamOptions>;
  entries?: ProviderEntry[];
  /** Agents that memory has room for; omitted means memory is not looked at. */
  room?: () => number;
  checkRunner?: CheckCommandRunner;
  handoffs?: HandoffRecorderPort;
  /** Runs on the harness before the team run starts. */
  prepare?: (harness: TeamTestHarness) => void;
  onReviewer: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<void> | void;
  /** What a reviewer says; omitted, all of them pass the work. */
  verdict?: (turn: RecordedTurn) => object;
  /** A failure it returns is the worker's whole reply. */
  onWorker?: (turn: RecordedTurn) => Promise<TeamTurnOutcome | void> | TeamTurnOutcome | void;
}

export const REJECT = {
  decision: "fail",
  score: 20,
  summary: "Not done",
  issues: [{ severity: "blocker", description: "Wrong text" }],
};

/** Solo tasks on files of their own, two reviewers each, and a count of how many agents work. */
export async function startPanelRun(scripted: PanelRun) {
  const seen = { open: 0, mostOpen: 0, reviewers: [] as RecordedTurn[] };
  const { room } = scripted;
  const harness: TeamTestHarness = createTeamHarness({
    entries: scripted.entries ?? agents(),
    handoffs: scripted.handoffs,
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
        const tasks = scripted.tasks.map((task) => {
          const planned = typeof task === "string" ? { id: task } : task;
          return { ...ALPHA, area: [`${planned.id}.txt`], ...planned };
        });
        return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
      }
      seen.open += 1;
      seen.mostOpen = Math.max(seen.mostOpen, seen.open);
      try {
        if (role === "reviewer") {
          seen.reviewers.push(turn);
          await scripted.onReviewer(turn, harness);
          return fencedBlock("chorus-verdict", scripted.verdict?.(turn) ?? PASS);
        }
        const failure = await scripted.onWorker?.(turn);
        if (failure !== undefined) return failure;
        const file = `${turn.thread.team!.taskId}.txt`;
        writeFileSync(join(turn.thread.worktree!.path, file), "done\n");
        return result();
      } finally {
        seen.open -= 1;
      }
    },
  });
  scripted.prepare?.(harness);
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

export const profilesOf = (turns: RecordedTurn[]) => turns.map((turn) => turn.thread.profileId);
