import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { failed, folderOf, PASS, result, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const SENT_BACK = {
  decision: "fail",
  score: 40,
  summary: "Not yet",
  issues: [{ severity: "major", description: "Handle the empty case" }],
};

const headOf = (turn: RecordedTurn): string => repoAt(folderOf(turn)).git("rev-parse", "HEAD");

/** The commits the prompt tells the reviewer to diff against. */
const diffsIn = (prompt: string): string[] =>
  [...prompt.matchAll(/`git diff ([0-9a-f]{7,40})`/g)].map(([, commit]) => commit!);

describe("what a reviewer is told about the change", () => {
  it("lists the files git sees changed, whatever the worker reports", async () => {
    const scripted = await startRun({
      options: { reviewersPerTask: 1 },
      worker: (turn) => {
        write(turn, "alpha.txt", "one\ntwo\n");
        write(turn, "unreported.txt", "three\n");
        return result();
      },
      reviewer: () => fencedBlock("chorus-verdict", PASS),
    });
    await scripted.settle();

    const [review] = scripted.turnsOf("reviewer");
    expect(review!.prompt).toContain(
      "Files changed, from git (2 files, +3 -0):\n- alpha.txt +2 -0\n- unreported.txt +1 -0",
    );
    expect(diffsIn(review!.prompt)).toEqual([review!.thread.worktree!.baseRef]);
    expect(scripted.task().changed).toMatchObject({ total: 2 });
  });

  it("names the commit the last round judged, also when the round is taken up again", async () => {
    const seen: string[] = [];
    const scripted = await startRun({
      options: { reviewersPerTask: 1 },
      worker: (turn, call) => {
        write(turn, call === 1 ? "alpha.txt" : "fix.txt");
        return result();
      },
      reviewer: (turn) => {
        seen.push(headOf(turn));
        if (seen.length === 1) return fencedBlock("chorus-verdict", SENT_BACK);
        return seen.length === 2 ? failed("Lost") : fencedBlock("chorus-verdict", PASS);
      },
    });
    await scripted.escalate();
    await scripted.retry();
    await scripted.settle();

    const reviews = scripted.turnsOf("reviewer");
    expect(reviews.map(({ thread }) => thread.title.slice(0, 11))).toEqual([
      "Reviewer R1",
      "Reviewer R2",
      "Reviewer R2",
    ]);
    const [first, second] = seen;
    const base = reviews[0]!.thread.worktree!.baseRef;
    expect(second).not.toBe(first);
    for (const { prompt } of reviews.slice(1)) {
      expect(diffsIn(prompt)).toEqual([first, base]);
      expect(prompt).toContain("- alpha.txt +1 -0\n- fix.txt +1 -0");
      expect(prompt).toMatch(/shows what changed since[^\n]*\n- fix\.txt \+1 -0\n(?!- )/);
    }
  });

  it("names no earlier commit when the worker changed nothing since", async () => {
    const scripted = await startRun({
      options: { reviewersPerTask: 1 },
      worker: (turn, call) => {
        if (call === 1) write(turn, "alpha.txt");
        return call === 1
          ? result()
          : fencedBlock("chorus-result", {
              summary: "Left as it is",
              filesChanged: ["alpha.txt"],
              checks: [],
              openQuestions: ["The empty case cannot happen"],
            });
      },
      reviewer: ({ prompt }) =>
        fencedBlock("chorus-verdict", prompt.includes("Review round: 1") ? SENT_BACK : PASS),
    });
    await scripted.settle();

    const reviews = scripted.turnsOf("reviewer");
    expect(reviews).toHaveLength(2);
    expect(diffsIn(reviews[1]!.prompt)).toHaveLength(1);
  });
});
