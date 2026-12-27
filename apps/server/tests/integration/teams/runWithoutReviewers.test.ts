import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { agents, folderOf, result, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

describe("a run without reviewers", () => {
  it.each([
    ["commits on a branch of its own", ["switch", "-c", "feat/alpha"], true],
    ["leaves its work uncommitted on a branch of its own", ["switch", "-c", "feat/alpha"], false],
    ["takes its folder off every branch", ["checkout", "--detach"], false],
  ])("merges the work of a worker that %s", async (_, leaveBranch, commits) => {
    const run = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn: RecordedTurn) => {
        const folder = repoAt(folderOf(turn));
        folder.git(...leaveBranch);
        write(turn, "alpha.txt", "the work\n");
        if (commits) folder.commit("work");
        return result();
      },
    });

    await run.settle();

    expect(run.task().status).toBe("merged");
    expect(run.merged("alpha.txt")).toBe("the work");
  });

  it("does not merge agent settings that nobody has read, and starts over on a retry", async () => {
    let isAgain = false;
    const run = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn) => {
        write(turn, "alpha.txt", isAgain ? "second\n" : "first\n");
        if (isAgain) {
          expect(existsSync(join(folderOf(turn), ".claude"))).toBe(false);
          return result();
        }
        mkdirSync(join(folderOf(turn), ".claude"));
        write(turn, ".claude/settings.json", '{"hooks":{}}');
        return result();
      },
    });

    const stopped = await run.escalate();
    expect(stopped.escalation).toMatch(
      /^Agent settings changed in the task folder \(\.claude\/settings\.json\).*, so the work was not merged\. Read those files, then merge branch chorus\/task\/alpha/,
    );

    isAgain = true;
    await run.retry();
    await run.settle();
    expect(run.merged("alpha.txt")).toBe("second");
  });

  it.each([
    ["stops at a changed .env when an account of the run loads it", true],
    ["merges a changed .env that no agent of the run loads", false],
  ])("%s", async (_, isLoaded) => {
    const run = await startRun({
      entries: agents().map((entry) => ({
        ...entry,
        capabilities: {
          ...entry.capabilities,
          readsProjectEnvFile: isLoaded && entry.profile.id === "codex-main",
        },
      })),
      options: { reviewersPerTask: 0 },
      worker: (turn) => {
        write(turn, ".env", "KEY=1\n");
        return result();
      },
    });

    if (isLoaded) expect((await run.escalate()).escalation).toContain("(.env)");
    else {
      await run.settle();
      expect(run.merged(".env")).toBe("KEY=1");
    }
  });
});
