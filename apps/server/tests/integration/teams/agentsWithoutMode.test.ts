import type { ProviderEntry } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, ALPHA, failed, result, startRun, write } from "./retryRig.js";
import {
  AGY_REF,
  cleanupTeamHarnesses,
  CLAUDE_REF,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const NOTICE =
  'agy-main gets no tasks in this run, because it has no "full" permission mode, which this project uses.';

/** The project of these runs uses Full access, which `agy-main` does not have. */
const entries = (): ProviderEntry[] =>
  agents().map((entry) =>
    entry.profile.id === AGY_REF.profileId
      ? { ...entry, capabilities: { ...entry.capabilities, permissionModes: ["plan", "auto"] } }
      : entry,
  );
const easy = [AGY_REF, CODEX_REF];
const options = { routing: { ...defaultTeamOptions().routing, easy, reviewers: [CLAUDE_REF] } };

describe("an agent without the project's permission mode", () => {
  it("gets no task, and the run says so once", async () => {
    const run = await startRun({
      entries: entries(),
      options,
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.settle();

    expect(run.turnsOf("worker").map((turn) => turn.thread.profileId)).toEqual(["codex-main"]);
    expect(run.messages().split(NOTICE)).toHaveLength(2);
  });

  it("may win a debate, but another agent then writes the code", async () => {
    const wrote: string[] = [];
    let winner = "";
    const run = await startRun({
      entries: entries(),
      options,
      plan: { ...ALPHA, topology: "debate" },
      worker: (turn) => {
        const { profileId, title, team } = turn.thread;
        if (team?.role === "judge") {
          // The proposals are shown in a random order.
          const [before = ""] = turn.prompt.split("the plan of agy-main");
          const isB = before.lastIndexOf("Proposal B") > before.lastIndexOf("Proposal A");
          winner = isB ? "B" : "A";
          const verdict = { winner, reasons: "Best", synthesis: "Do that" };
          return fencedBlock("chorus-judge", verdict);
        }
        if (title.startsWith("Proposal")) {
          const summary = `the plan of ${profileId}`;
          const nothing = { filesChanged: [], checks: [], openQuestions: [] };
          return fencedBlock("chorus-result", { summary, ...nothing });
        }
        wrote.push(profileId);
        write(turn, "alpha.txt");
        return result();
      },
    });

    const done = await run.harness.waitForTask(run.run.id, "alpha", ({ status }) =>
      ["merged", "escalated"].includes(status),
    );

    expect(done.escalation).toBeNull();
    const proposals = run
      .turnsOf("worker")
      .map(({ thread }) => `${thread.title} ${thread.profileId}`);
    expect(proposals).toContain(`Proposal ${winner}: Alpha agy-main`);
    expect(wrote).toEqual(["codex-main"]);
  });

  it("cannot be given a task by hand", async () => {
    const run = await startRun({ entries: entries(), options, worker: () => failed("no") });
    await run.escalate();
    const params = { runId: run.run.id, taskId: run.task().id };

    await expect(run.harness.service.assign({ ...params, assignee: AGY_REF })).rejects.toThrow(
      'agy-main has no "full" permission mode, which this project uses',
    );
    await run.harness.service.assign({ ...params, assignee: CLAUDE_REF });
    expect(run.task().assignee).toEqual(CLAUDE_REF);
  });

  it("is not mentioned when the owner named no agents", async () => {
    const harness = createTeamHarness({ entries: entries(), script: () => failed("no plan") });
    const run = await harness.service.create({ projectId: harness.project.id, goal: "Ship it" });

    const texts = harness.rig.store.listTeamMessages(run.id, { limit: 100 }).map((m) => m.text);
    expect(texts.join("\n")).not.toContain("agy-main");
  });
});
