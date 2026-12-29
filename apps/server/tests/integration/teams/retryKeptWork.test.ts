import { existsSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import {
  agents,
  ALPHA,
  failed,
  folderOf,
  readIfThere,
  result,
  startRun,
  write,
} from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, makeProviderEntry } from "./teamHarness.js";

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

describe("a retry of a task whose folder left the task branch", () => {
  it("keeps the folder, through the merge, and does not claim its work was carried over", async () => {
    const run = await startRun({
      worker: (turn, call) => {
        if (call === 1) {
          repoAt(folderOf(turn)).git("checkout", "--detach", "--quiet");
          write(turn, "partial.txt", "half done\n");
          return failed("ran out of context");
        }
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.escalate();
    const old = folderOf(run.turnsOf("worker")[0]!);

    await run.retry();
    await run.settle();

    expect(run.task().status).toBe("merged");
    expect(readIfThere(old, "partial.txt")).toBe("half done\n");
    expect(run.messages()).toContain(old);
    expect(run.turnsOf("worker")[1]!.prompt).not.toContain("already in this folder");
  });
});

describe("a retry after the worker wrote an env file", () => {
  it("keeps the branch when no agent of the run reads it", async () => {
    let found: string | null = null;
    const run = await startRun({
      prepare: ({ repo }) => {
        repo.write(".gitignore", ".env\n");
        repo.commit("ignore env");
      },
      worker: (turn, call) => {
        if (call === 1) {
          write(turn, ".env", "PORT=1\n");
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

    await run.retry();
    await run.settle();

    expect(found).toContain("half done");
    expect(run.turnsOf("worker")[1]!.thread.worktree?.branch).toBe(branch);
  });

  it("starts over, naming and keeping the folder, when an agent of the run would load it", async () => {
    const entries = agents().map((entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities, readsProjectEnvFile: true },
    }));
    const run = await startRun({
      entries,
      worker: (turn, call) => {
        if (call === 1) {
          write(turn, ".env", "PORT=1\n");
          return failed("ran out of context");
        }
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.escalate();
    const old = folderOf(run.turnsOf("worker")[0]!);
    const branch = run.task().branch;

    await run.retry();
    await run.settle();

    expect(run.turnsOf("worker")[1]!.thread.worktree?.branch).not.toBe(branch);
    expect(existsSync(old)).toBe(true);
    expect(run.messages()).toContain(old);
    expect(run.messages()).toContain(".env");
  });
});

describe("retrying a review that lost a reviewer after the folder was edited by hand", () => {
  it("merges the edit instead of showing it to a reviewer and dropping it", async () => {
    let lost = false;
    const run = await startRun({
      worker: (turn, call) => {
        if (call === 1) write(turn, "alpha.txt", "as reviewed\n");
        else write(turn, "note.txt");
        return result();
      },
      reviewer: (turn) => {
        if (turn.thread.profileId === "agy-main" && !lost) {
          lost = true;
          return failed("not signed in");
        }
        return fencedBlock("chorus-verdict", {
          decision: "pass",
          score: 95,
          summary: "Fine",
          issues: [],
        });
      },
    });
    await run.escalate();
    write(run.turnsOf("worker")[0]!, "alpha.txt", "hand fixed\n");

    await run.retry();
    await run.settle();

    expect(run.merged("alpha.txt")).toContain("hand fixed");
    expect(run.turnsOf("reviewer")).toHaveLength(4);
  });
});

describe("a retried pipeline stage", () => {
  const PIPELINE = {
    ...ALPHA,
    topology: "pipeline",
    stages: ["draft", "finish"].map((id) => ({
      id,
      title: id,
      brief: `Write ${id}.txt`,
      kind: "implement",
      difficulty: "easy",
      acceptance: [`${id}.txt exists`],
    })),
  };

  it("is not told its failed work is in the folder, which was reset", async () => {
    let found: string | null = "not looked";
    const run = await startRun({
      plan: PIPELINE,
      worker: (turn, call) => {
        if (call === 1) {
          write(turn, "draft.txt");
          return result();
        }
        if (call === 2) {
          write(turn, "finish.txt");
          return failed("ran out of context");
        }
        found = readIfThere(folderOf(turn), "finish.txt");
        write(turn, "finish.txt");
        return result();
      },
    });
    await run.escalate();

    await run.retry();
    await run.settle();

    const retried = run.turnsOf("worker")[2]!;
    expect(found).toBeNull();
    expect(retried.prompt).toContain("ran out of context");
    expect(retried.prompt).not.toContain("already in this folder");
  });
});
