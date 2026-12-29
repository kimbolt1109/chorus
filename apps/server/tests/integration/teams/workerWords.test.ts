import { afterEach, describe, expect, it, vi } from "vitest";

import { anAssistantItem, aRun } from "@tests/support/entities.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { failed, PASS, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type TeamTestHarness } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const QUESTION = "OWNER-DECISION: may alpha.txt drop the BOM? I assumed yes.";

const asking = () =>
  fencedBlock("chorus-result", {
    summary: "Wrote alpha",
    filesChanged: ["alpha.txt"],
    checks: [],
    openQuestions: [QUESTION],
  });

describe("what a worker leaves in words", () => {
  it("puts its open questions into the run's summary, whatever the conductor writes", async () => {
    const scripted = await startRun({
      worker: (turn) => {
        write(turn, "alpha.txt");
        return asking();
      },
    });
    await scripted.settle();

    const summaryTurn = scripted.turnsOf("conductor").at(-1)!;
    expect(summaryTurn.prompt).toContain("Write the summary");
    expect(summaryTurn.prompt).toContain(QUESTION);
    const { summary } = scripted.harness.rig.store.getTeamRun(scripted.run.id)!;
    expect(summary).toBe(`Done.\n\n## Questions the agents left open\n- Alpha: ${QUESTION}`);
  });

  it("gives a retry the failed worker's last words, and no reviewer", async () => {
    let harness: TeamTestHarness | null = null;
    const words = "FINDING: the header row is optional. LEFT: the totals line.";
    const scripted = await startRun({
      prepare: (made) => (harness = made),
      worker: (turn, call) => {
        write(turn, "alpha.txt");
        if (call > 1) return asking();
        const threadId = turn.thread.id;
        harness!.rig.unitOfWork.run((tx) => {
          tx.putRun(aRun({ id: "failed-run", threadId, status: "failed" }));
          tx.putItem(threadId, "failed-run", anAssistantItem("said", words));
          tx.putItem(threadId, "failed-run", {
            id: "list",
            status: "completed",
            type: "todo_list",
            entries: [
              { text: "Read the files", status: "completed" },
              { text: "Write the totals line", status: "in_progress" },
            ],
          });
        });
        return failed("Usage limit reached");
      },
      reviewer: () => fencedBlock("chorus-verdict", PASS),
    });
    await scripted.escalate("Usage limit reached");
    await scripted.retry();
    await scripted.settle();

    const [first, second] = scripted.turnsOf("worker");
    expect(first!.prompt).not.toContain("FINDING");
    expect(second!.prompt).toContain(`last words, not checked:\n${words}`);
    expect(second!.prompt).toContain("Its open to-dos:\n- Write the totals line\n");
    expect(second!.prompt).not.toContain("Read the files");
    const reviews = scripted.turnsOf("reviewer");
    expect(reviews.length).toBeGreaterThan(0);
    for (const { prompt } of reviews) expect(prompt).not.toContain("FINDING");
  });
});
