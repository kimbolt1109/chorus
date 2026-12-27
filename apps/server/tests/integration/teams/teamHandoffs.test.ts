import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_PREFERENCES, type CompletedHandoff } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OrchestrationService } from "@/domain/orchestration/orchestrationService.js";
import { OrchestrationHandoffRecorder } from "@/domain/orchestration/teamHandoffRecorder.js";
import { NOOP_HANDOFF_RECORDER } from "@/domain/teams/teamHandoffs.js";
import type { HandoffRecorderPort } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const ALPHA_PLAN = {
  summary: "Build alpha.",
  tasks: [
    {
      id: "alpha",
      title: "Build alpha",
      brief: "Write alpha.txt",
      dependsOn: [],
      area: ["alpha.txt"],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: ["alpha.txt exists"],
    },
  ],
  risks: [],
};

interface Rig {
  harness: ReturnType<typeof createTeamHarness>;
  orchestration: OrchestrationService;
  runId: Promise<string>;
}

/** Runs one solo task to the final approval gate, with the real orchestration service recording. */
function startSoloRun(options: {
  grokBotEnabled: boolean;
  onWorkerTurn?: (turn: RecordedTurn, orchestration: OrchestrationService) => void;
  onReviewerTurn?: (turn: RecordedTurn) => void;
}): Rig {
  let recorder: HandoffRecorderPort = NOOP_HANDOFF_RECORDER;
  let orchestration: OrchestrationService | null = null;
  const harness = createTeamHarness({
    handoffs: { open: (request) => recorder.open(request) },
    script: (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary the user reads")) return "Shipped alpha.";
        return fencedBlock("chorus-plan", ALPHA_PLAN);
      }
      if (role === "worker") {
        writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), "alpha\n");
        options.onWorkerTurn?.(turn, orchestration!);
        return fencedBlock("chorus-result", {
          summary: "Wrote alpha",
          filesChanged: ["alpha.txt"],
          checks: [],
          openQuestions: [],
        });
      }
      if (role === "reviewer") {
        options.onReviewerTurn?.(turn);
        return fencedBlock("chorus-verdict", {
          decision: "pass",
          score: 95,
          summary: "Meets the acceptance checks",
          issues: [],
        });
      }
      throw new Error(`Unexpected turn: ${role}`);
    },
  });
  orchestration = new OrchestrationService({
    store: harness.rig.store,
    providers: harness.providers,
  });
  recorder = new OrchestrationHandoffRecorder(orchestration);
  harness.rig.store.transaction((tx) => {
    tx.setValue("preferences", {
      ...DEFAULT_PREFERENCES,
      grokBotEnabled: options.grokBotEnabled,
    });
  });

  const runId = (async () => {
    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship alpha",
      options: defaultTeamOptions({ reviewersPerTask: 1 }),
    });
    await harness.waitForRun(created.id, (run) => run.status === "awaiting_plan_approval");
    await harness.service.approvePlan({ runId: created.id });
    await harness.waitForRun(created.id, (run) => run.status === "awaiting_final_approval");
    return created.id;
  })();
  return { harness, orchestration, runId };
}

function byRole(recent: readonly CompletedHandoff[], role: string): CompletedHandoff {
  const found = recent.find((entry) => entry.handoff.toRole === role);
  if (found === undefined) throw new Error(`No finished ${role} handoff`);
  return found;
}

describe("Team engine: GrokBot handoffs", () => {
  it("records a coder handoff while the worker runs and completes it clean, then a read-only reviewer handoff", async () => {
    let activeDuringWork: string[] = [];
    const rig = startSoloRun({
      grokBotEnabled: true,
      onWorkerTurn: (_turn, orchestration) => {
        activeDuringWork = orchestration.listHandoffs().map((h) => h.toRole);
      },
    });
    const diff = vi.spyOn(rig.harness.git, "diff");
    await rig.runId;

    expect(diff).toHaveBeenCalled();
    expect(activeDuringWork).toEqual(["coder"]);
    expect(rig.orchestration.listHandoffs()).toEqual([]);

    const recent = rig.orchestration.getTopologySnapshot().recentHandoffs ?? [];
    expect(recent).toHaveLength(2);

    const coder = byRole(recent, "coder");
    expect(coder.violations).toEqual([]);
    expect(coder.handoff).toMatchObject({
      fromLayer: "chief",
      toLayer: "specialist",
      fromRole: "chief",
      objective: "Worker: Build alpha",
      acceptanceChecks: ["alpha.txt exists"],
      writeBoundary: { mode: "isolated_worktree", allowedPaths: [], forbiddenPaths: [".git/"] },
    });
    expect(coder.handoff.assignee?.profileId).toBe("claude-main");

    const reviewer = byRole(recent, "verifier");
    expect(reviewer.violations).toEqual([]);
    expect(reviewer.handoff.writeBoundary.mode).toBe("read_only");
    expect(reviewer.handoff.objective).toBe("Review round 1: Build alpha");
    expect(reviewer.handoff.assignee?.profileId).not.toBe("claude-main");
  });

  it("records a reviewer that edits files as a violation and still finishes the run", async () => {
    const rig = startSoloRun({
      grokBotEnabled: true,
      onReviewerTurn: (turn) => {
        writeFileSync(join(turn.thread.worktree!.path, "stray.txt"), "reviewer was here\n");
      },
    });
    await rig.runId;

    const recent = rig.orchestration.listRecentHandoffs();
    expect(byRole(recent, "verifier").violations).toEqual([
      { path: "stray.txt", reason: "read_only" },
    ]);
    expect(byRole(recent, "coder").violations).toEqual([]);
    expect(rig.orchestration.listHandoffs()).toEqual([]);
  });

  it("records nothing and never measures a diff while GrokBot is off", async () => {
    let activeDuringWork: unknown[] = [];
    const rig = startSoloRun({
      grokBotEnabled: false,
      onWorkerTurn: (_turn, orchestration) => {
        activeDuringWork = orchestration.listHandoffs();
      },
    });
    const diff = vi.spyOn(rig.harness.git, "diff");
    await rig.runId;

    expect(activeDuringWork).toEqual([]);
    expect(rig.orchestration.listHandoffs()).toEqual([]);
    expect(rig.orchestration.listRecentHandoffs()).toEqual([]);
    expect(rig.orchestration.getTopologySnapshot()).toMatchObject({ enabled: false, layers: [] });
    // A handoff is measured against the worktree. The one diff is the list of files for the review.
    expect(diff.mock.calls.map(([, , to]) => to)).toEqual(["HEAD"]);
  });
});
