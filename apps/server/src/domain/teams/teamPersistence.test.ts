import { describe, expect, it } from "vitest";

import { aProject, aProviderEntry, aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

import {
  authoredBrief,
  buildRoutingContext,
  deriveDefaultOptions,
  TeamPersistence,
  withRetryNote,
} from "./teamPersistence.js";

describe("TeamPersistence.resetInterruptedTasks", () => {
  it("requests a fresh review for an unmerged task that used the worker's provider", () => {
    const rig = createStreamRig();
    try {
      const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
      const run = aTeamRun();
      const worker = { profileId: "worker", model: "model-a" };
      const reviewer = { profileId: "other-account", model: "model-b" };
      const secondAccount = aProviderEntry(reviewer.profileId);
      const routing = buildRoutingContext(
        [
          aProviderEntry(worker.profileId),
          {
            ...secondAccount,
            capabilities: { ...secondAccount.capabilities, permissionModes: ["plan"] },
          },
        ],
        {},
        run.options.usageCutoffPercent,
      );
      const task = aTeamTask({
        runId: run.id,
        status: "merging",
        assignee: worker,
        reviewRound: 1,
        verdicts: [
          {
            id: "old-review",
            taskId: "task-1",
            round: 1,
            reviewer,
            threadId: "review-thread",
            independent: true,
            at: run.updatedAt,
            decision: "pass",
            score: 100,
            summary: "Looks right",
            issues: [],
          },
        ],
      });
      rig.unitOfWork.run((tx) => {
        tx.putProject(aProject());
        tx.putTeamRun(run);
        tx.putTeamTask(task);
      });

      expect(persistence.resetInterruptedTasks(run, routing)).toBe(true);
      expect(persistence.listTasks(run.id)).toEqual([
        expect.objectContaining({ status: "awaiting_review", verdicts: task.verdicts }),
      ]);
    } finally {
      rig.store.close();
    }
  });
});

describe("team brief sections", () => {
  it("returns the authored brief unchanged when Chorus appended nothing", () => {
    expect(authoredBrief("Write first.txt")).toBe("Write first.txt");
  });

  it("appends a retry note as its own section and strips it for comparison", () => {
    const brief = withRetryNote("Write first.txt", "  Use UTF-8  ");

    expect(brief).toContain("Use UTF-8");
    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("keeps the brief as-is for an empty retry note", () => {
    expect(withRetryNote("Write first.txt", "   ")).toBe("Write first.txt");
  });

  it("strips a debate synthesis section as well", () => {
    const brief = `Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming`;

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });

  it("strips both appended sections when a debate task is retried", () => {
    const brief = withRetryNote(
      "Write first.txt\n\n## Synthesized Approach (from team debate)\nPrefer streaming",
      "Use UTF-8",
    );

    expect(authoredBrief(brief)).toBe("Write first.txt");
  });
});

describe("deriveDefaultOptions", () => {
  it("excludes replay when real enabled providers exist and prefers claude as conductor", () => {
    const agy = {
      ...aProviderEntry("agy"),
      profile: { ...aProviderEntry("agy").profile, id: "agy", kind: "acp" as const, enabled: true },
    };
    const codex = {
      ...aProviderEntry("codex"),
      profile: {
        ...aProviderEntry("codex").profile,
        id: "codex",
        kind: "codex" as const,
        enabled: true,
      },
    };
    const claude = {
      ...aProviderEntry("claude"),
      profile: {
        ...aProviderEntry("claude").profile,
        id: "claude",
        kind: "claude" as const,
        enabled: true,
      },
    };
    const replay = {
      ...aProviderEntry("replay"),
      profile: {
        ...aProviderEntry("replay").profile,
        id: "replay",
        kind: "replay" as const,
        enabled: true,
      },
    };

    const options = deriveDefaultOptions([agy, codex, replay, claude]);
    expect(options).not.toBeNull();
    expect(options!.conductor.profileId).toBe("claude");
    expect(options!.routing.easy.map((r) => r.profileId)).toEqual(["claude", "agy", "codex"]);
    expect(options!.routing.easy.some((r) => r.profileId === "replay")).toBe(false);
  });

  it("falls back to replay with replay-fast when only replay is enabled", () => {
    const disabledClaude = {
      ...aProviderEntry("claude"),
      profile: {
        ...aProviderEntry("claude").profile,
        id: "claude",
        kind: "claude" as const,
        enabled: false,
      },
    };
    const replay = {
      ...aProviderEntry("replay"),
      profile: {
        ...aProviderEntry("replay").profile,
        id: "replay",
        kind: "replay" as const,
        enabled: true,
      },
    };

    const options = deriveDefaultOptions([disabledClaude, replay]);
    expect(options).not.toBeNull();
    expect(options!.conductor).toEqual({ profileId: "replay", model: "replay-fast" });
    expect(options!.routing.easy).toEqual([{ profileId: "replay", model: "replay-fast" }]);
  });
});

describe("TeamPersistence.applyPlan", () => {
  it("preserves unchanged merged tasks by default and resets attempts on replanned non-merged tasks", () => {
    const rig = createStreamRig();
    const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
    const run = aTeamRun({ id: "run-1" });
    rig.unitOfWork.run((tx) => {
      tx.putProject(aProject());
      tx.putTeamRun(run);
      tx.putTeamTask(
        aTeamTask({
          runId: "run-1",
          id: "t-merged",
          status: "merged",
          attempts: 2,
          planned: {
            id: "t-merged",
            title: "Merged",
            brief: withRetryNote("Keep this work", "old retry note"),
            dependsOn: [],
            area: ["a.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        }),
      );
      tx.putTeamTask(
        aTeamTask({
          runId: "run-1",
          id: "t-failed",
          status: "escalated",
          attempts: 3,
          planned: {
            id: "t-failed",
            title: "Failed",
            brief: "Old brief",
            dependsOn: [],
            area: ["b.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        }),
      );
    });

    const applied = persistence.applyPlan(
      "run-1",
      {
        summary: "Revised",
        tasks: [
          {
            id: "t-merged",
            title: "Merged",
            brief: "Keep this work",
            dependsOn: [],
            area: ["a.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
          {
            id: "t-failed",
            title: "Failed",
            brief: "Updated brief",
            dependsOn: [],
            area: ["b.ts"],
            kind: "implement",
            difficulty: "easy",
            topology: "solo",
            acceptance: ["works"],
          },
        ],
        risks: [],
      },
      (current) => ({ ...current, status: "awaiting_plan_approval" }),
    );

    expect(applied).not.toBeNull();
    const merged = applied!.tasks.find((t) => t.id === "t-merged");
    const replanned = applied!.tasks.find((t) => t.id === "t-failed");
    expect(merged?.status).toBe("merged");
    expect(merged?.attempts).toBe(2);
    expect(replanned?.status).toBe("pending");
    expect(replanned?.attempts).toBe(0);
    rig.store.close();
  });
});
