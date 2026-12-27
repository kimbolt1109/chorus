import { setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { MEMORY_REREAD_MS } from "@/domain/teams/memoryCap.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { busyTurns, quitDuring } from "./restartRig.js";
import {
  agents,
  ALPHA,
  failed,
  folderOf,
  readIfThere,
  result,
  startRun,
  WAIT_MS,
  write,
} from "./retryRig.js";
import {
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

let othersEnd = (): void => undefined;

afterEach(async () => {
  othersEnd();
  vi.restoreAllMocks();
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const DECISION = "Use a map, not a list";
const judged = () =>
  fencedBlock("chorus-judge", { winner: "A", reasons: "fine", synthesis: DECISION, scores: [] });
const isJudge = (turn: RecordedTurn) => turn.thread.team?.role === "judge";
const isProposal = (turn: RecordedTurn) => turn.thread.title.startsWith("Proposal");

describe("the worker that carries out a debate", () => {
  it.each([
    ["its account is busy", ["one", "two"], 64],
    ["memory is short", ["one"], 0],
  ])("waits like any other when %s as the judge ends", async (_why, others, gigabytesLeft) => {
    let gigabytes = 64;
    // Free memory is read again only after a while, and that while is over when the judge ends.
    let passedMs = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + passedMs);
    let judgeEnds = (): void => undefined;
    const othersWork = new Promise<void>((resolve) => (judgeEnds = resolve));
    const debateWaits = new Promise<void>((resolve) => (othersEnd = resolve));
    let busy = 0;
    const harness = createTeamHarness({
      entries: agents(),
      memory: { freeBytes: () => gigabytes * 1024 ** 3 },
      script: async (turn) => {
        const { role, taskId } = turn.thread.team ?? {};
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "Done.";
          return fencedBlock("chorus-plan", {
            summary: "Three",
            risks: [],
            tasks: [
              { ...ALPHA, topology: "debate" },
              ...others.map((id) => ({ ...ALPHA, id, title: id, area: [`${id}.txt`] })),
            ],
          });
        }
        if (isJudge(turn)) {
          await othersWork;
          gigabytes = gigabytesLeft;
          passedMs = MEMORY_REREAD_MS;
          return judged();
        }
        if (isProposal(turn)) return result();
        if (others.includes(taskId ?? "")) {
          busy += 1;
          if (busy === others.length) judgeEnds();
          await debateWaits;
        }
        write(turn, `${taskId}.txt`);
        return result();
      },
    });
    const row = [CLAUDE_REF];
    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship",
      options: defaultTeamOptions({
        requirePlanApproval: false,
        reviewersPerTask: 0,
        maxParallel: 3,
        routing: {
          easy: row,
          medium: row,
          hard: row,
          hardest: row,
          reviewers: [CODEX_REF],
          judges: [CODEX_REF],
        },
      }),
    });

    const waiting = await harness.waitForTask(run.id, "alpha", (t) => t.approach !== undefined);
    expect(waiting).toMatchObject({ status: "ready", approach: DECISION, escalation: null });
    await setTimeout(500);
    expect(harness.turns.map(({ thread }) => thread.title)).not.toContain("Implementer: Alpha");
    othersEnd();
    await harness.waitForTask(run.id, "alpha", (t) => t.status === "merged", WAIT_MS);

    const ofDebate = harness.turns.filter((turn) => turn.thread.team?.taskId === "alpha");
    expect(ofDebate.filter(isJudge)).toHaveLength(1);
    expect(ofDebate.filter(isProposal)).toHaveLength(2);
    expect(ofDebate.at(-1)!.prompt).toContain(DECISION);
  });

  it("alone starts again when Uriel stopped during its turn, from what it left", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          if (isJudge(turn)) return judged();
          if (isProposal(turn)) return result();
          write(turn, "alpha.txt", "half done\n");
          return stopping.stay();
        },
      },
      { reviewersPerTask: 0, maxParallel: 3 },
      { plan: { topology: "debate" } },
    );
    expect(started.cut).toMatchObject({ status: "running", reviewRound: 0 });
    let found: string | null = null;

    started.restart({
      worker: (turn) => {
        if (isJudge(turn)) return judged();
        if (isProposal(turn)) return result();
        found = readIfThere(folderOf(turn), "alpha.txt");
        return result();
      },
    });

    expect(await started.settled()).toEqual(["README.md", "alpha.txt"]);
    expect(started.turnsAfter("judge")).toHaveLength(0);
    const [implementer, ...more] = started.turnsAfter("worker");
    expect(more).toHaveLength(0);
    expect(implementer!.prompt).toContain(DECISION);
    expect(found).toBe("half done\n");
  });

  it("follows a new debate when the owner retries the task", async () => {
    const titles: string[] = [];
    const started = await startRun({
      entries: agents(),
      plan: { ...ALPHA, topology: "debate" },
      options: { reviewersPerTask: 0, maxParallel: 3 },
      worker: (turn) => {
        titles.push(turn.thread.title.split(":")[0]!);
        if (isJudge(turn)) return judged();
        if (isProposal(turn)) return result();
        const isFirst = titles.filter((title) => title === "Implementer").length === 1;
        write(turn, "alpha.txt");
        return isFirst ? failed("the build broke") : result();
      },
    });
    await started.escalate("Debate implementer failed");
    titles.length = 1;
    titles[0] = "Implementer";

    await started.retry();
    await started.settle();

    expect(titles.slice(1).toSorted()).toEqual([
      "Implementer",
      "Judge",
      "Proposal A",
      "Proposal B",
    ]);
  });
});
