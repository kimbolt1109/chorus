import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { seededOrder, type PlannedTask, type TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlaybookService } from "@/domain/playbook/playbookService.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import { lessonsReply, scriptedTurns } from "@tests/support/playbook.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
  type RecordedTurn,
  type TeamTestHarness,
  type CreateHarnessOptions,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const WAIT_MS = 150_000;
const CLAUDE = { profileId: "claude-main", model: "opus" };
const CODEX = { profileId: "codex-main", model: "codex-1" };
const AGY = { profileId: "agy-main", model: "gemini" };

const BEST_OF_TWO: PlannedTask = {
  id: "alpha",
  title: "alpha",
  brief: "Write alpha.txt",
  dependsOn: [],
  area: ["alpha.txt"],
  kind: "implement",
  difficulty: "hardest",
  topology: "best_of_n",
  n: 2,
  acceptance: ["alpha.txt exists"],
};

/** Each attempt writes its own letter; the judge takes the first label it may pick. */
function script(task: PlannedTask, reviewPasses: (nth: number) => boolean = () => true) {
  let reviews = 0;
  return (turn: RecordedTurn): string => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks: [task] });
    }
    if (role === "judge") {
      const first = /Valid labels for "winner": (\w)/.exec(turn.prompt)?.[1] ?? "A";
      return fencedBlock("chorus-judge", { winner: first, reasons: "Best", synthesis: "" });
    }
    if (role === "reviewer") {
      reviews += 1;
      const passed = reviewPasses(reviews);
      return fencedBlock("chorus-verdict", {
        decision: passed ? "pass" : "fail",
        score: passed ? 95 : 40,
        summary: "Checked",
        issues: passed ? [] : [{ severity: "major", description: "Not enough." }],
      });
    }
    const letter = turn.thread.title.startsWith("Attempt B") ? "B" : "A";
    writeFileSync(
      join(turn.thread.worktree!.path, "alpha.txt"),
      `written by ${letter}, turn ${turn.turnIndex}\n`,
    );
    return fencedBlock("chorus-result", {
      summary: `Attempt ${letter}`,
      filesChanged: ["alpha.txt"],
      checks: [],
      openQuestions: [],
    });
  };
}

/**
 * Passes where the file's text is accepted; its output names the folder it ran in and, when it
 * fails, what `says` makes of that text.
 */
function checkOf(
  accepts: (text: string) => boolean,
  says: (text: string) => string = (text) => `FAIL alpha.txt: ${text.trim()}`,
): CheckCommandRunner {
  return {
    run: async (cwd, command) => {
      const file = join(cwd, "alpha.txt");
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      const passed = accepts(text);
      const tail = passed ? `ran in ${cwd}` : `ran in ${cwd}\n${says(text)}`;
      return { command, passed, exitCode: passed ? 0 : 1, tail };
    },
  };
}

async function start(
  options: Partial<CreateHarnessOptions>,
  run: Partial<TeamOptions> = {},
): Promise<{ harness: TeamTestHarness; runId: string }> {
  const harness = createTeamHarness({
    script: script(BEST_OF_TWO),
    checkCommand: "pnpm test",
    checkRunner: checkOf(() => true),
    ...options,
  });
  const base = defaultTeamOptions();
  const created = await harness.service.create({
    projectId: harness.project.id,
    goal: "Write alpha",
    options: defaultTeamOptions({
      reviewersPerTask: 1,
      requirePlanApproval: false,
      routing: { ...base.routing, judges: [CLAUDE, AGY, CODEX] },
      ...run,
    }),
  });
  await harness.waitForRun(
    created.id,
    ({ status }) => status === "awaiting_final_approval",
    WAIT_MS,
  );
  return { harness, runId: created.id };
}

const turnsOf = (harness: TeamTestHarness, role: string) =>
  harness.turns.filter((turn) => turn.thread.team?.role === role);

const notes = (harness: TeamTestHarness, runId: string) =>
  harness.rig.store.listTeamMessages(runId, { limit: 100 }).map((message) => message.text);

describe("judging best-of-N on evidence", () => {
  it("shows the judge each diff and check result, in the order of the stored seed", async () => {
    const { harness, runId } = await start({});

    const [judge] = turnsOf(harness, "judge");
    const [task] = harness.rig.store.listTeamTasks(runId);
    const { prompt } = judge!;
    expect(prompt).toContain("+written by A, turn 1");
    expect(prompt).toContain("+written by B, turn 1");
    expect(prompt.match(/Check command `pnpm test` passed/g)).toHaveLength(2);
    // Neither an author nor a candidate's folder is named.
    expect(prompt).not.toContain("claude-main");
    expect(prompt).not.toContain("-v1-a1");

    const shown = [...prompt.matchAll(/^Candidate (\w)\n\nSummary:/gm)].map((match) => match[1]);
    expect(shown).toEqual(seededOrder(["A", "B"], task!.judgeSeed!, (label) => label));
    expect([...task!.candidateProfileIds!].sort()).toEqual(["claude-main", "codex-main"]);
    // The judge's provider wrote neither candidate.
    expect(judge!.thread.profileId).toBe("agy-main");
  });

  it("takes the only attempt that passes the check, without asking a judge", async () => {
    const { harness, runId } = await start({
      checkRunner: checkOf((text) => text.includes("by B")),
    });

    const [task] = harness.rig.store.listTeamTasks(runId);
    expect(turnsOf(harness, "judge")).toEqual([]);
    expect(task).toMatchObject({ status: "merged", result: { summary: "Attempt B" } });
    expect(notes(harness, runId).join("\n")).toContain("Only attempt B can win");
  });

  it("lets the judge have an attempt whose check fails as the starting commit does", async () => {
    // B's folder lacks what the check needs, exactly like a fresh folder of the starting commit.
    const { harness, runId } = await start({
      checkRunner: checkOf(
        (text) => text.includes("by A"),
        () => "Error: Cannot find module 'dep'",
      ),
    });

    const [judge] = turnsOf(harness, "judge");
    expect(judge!.prompt).toContain('Valid labels for "winner":');
    expect(judge!.prompt).toMatch(/Valid labels for "winner": (A, B|B, A)\./);
    expect(judge!.prompt).toContain(
      "The check fails for B the same way as on the commit this task started from",
    );
    expect(notes(harness, runId).join("\n")).not.toContain("can win");
  });

  it("scores the lesson contest on how the winner's review went", async () => {
    let playbook: PlaybookService | null = null;
    const { harness } = await start({
      script: script(BEST_OF_TWO, (nth) => nth > 1),
      lessons: (rig, providers) => {
        let next = 0;
        playbook = new PlaybookService({
          store: rig.store,
          providers,
          turns: scriptedTurns(lessonsReply({})),
          mode: () => "suggest",
          clock: () => new Date().toISOString(),
          newId: () => `id-${(next += 1)}`,
        });
        const rule = "Read the callers.";
        const { id } = playbook.save({ role: "builder", projectId: null, rule });
        playbook.decide({ lessonId: id, action: "try" });
        return playbook;
      },
    });

    expect(turnsOf(harness, "reviewer")).toHaveLength(2);
    expect(playbook!.snapshot().lessons[0]!.lesson.results).toEqual([
      expect.objectContaining({ passed: false }),
    ]);
  });
});

describe("a short review panel", () => {
  it("is reported when fewer reviewers can be staffed than the run asks for", async () => {
    const solo: PlannedTask = { ...BEST_OF_TWO, topology: "solo", difficulty: "easy" };
    const { harness, runId } = await start(
      {
        script: script(solo),
        entries: [
          makeProviderEntry("claude-main", "claude"),
          makeProviderEntry("codex-main", "codex"),
        ],
      },
      { reviewersPerTask: 2 },
    );

    expect(turnsOf(harness, "reviewer")).toHaveLength(1);
    expect(notes(harness, runId)).toContain(
      'Task "alpha": only 1 of 2 reviewers could be staffed for round 1.',
    );
  });
});
