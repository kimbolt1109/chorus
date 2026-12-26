import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, failed, folderOf, readIfThere, result, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, makeProviderEntry } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

describe("a retry that could not start a worker", () => {
  it("still has the kept branch for the retry after it", async () => {
    const entries = agents();
    const working = [...entries];
    let found: string | null = null;
    const run = await startRun({
      entries,
      worker: (turn, call) => {
        if (call === 1) {
          write(turn, "partial.txt", "half done\n");
          return failed("ran out of context");
        }
        found = readIfThere(folderOf(turn), "partial.txt");
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.escalate();
    const branch = run.task().branch;

    working.forEach(({ profile }, index) => {
      entries[index] = makeProviderEntry(profile.id, "claude", { enabled: false });
    });
    await run.retry();
    await run.escalate("no provider with quota");
    entries.splice(0, entries.length, ...working);
    await run.retry();
    await run.settle();

    const second = run.turnsOf("worker")[1]!;
    expect(found).toContain("half done");
    expect(second.thread.worktree?.branch).toBe(branch);
    expect(second.prompt).toContain("already in this folder");
  });
});
