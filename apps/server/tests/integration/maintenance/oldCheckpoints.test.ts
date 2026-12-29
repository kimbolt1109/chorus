import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OldCheckpoints } from "@/domain/maintenance/oldCheckpoints.js";
import { startAutomationHarness } from "@tests/integration/automation/automationHarness.js";
import { aProject, aRun, aThread } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, RecordingSink, type StreamRig } from "@tests/support/streams.js";

vi.setConfig({ testTimeout: 60_000 });

const NOW = Date.parse("2026-12-27T12:00:00.000Z");

function checkpointFrom(repo: TempRepo, name: string, daysAgo: number, now = NOW): void {
  const date = new Date(now - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  const id = execFileSync(gitPathForTests(), ["commit-tree", "HEAD^{tree}", "-m", name], {
    cwd: repo.dir,
    env: { ...hermeticEnv(), GIT_COMMITTER_DATE: date },
    encoding: "utf8",
  }).trim();
  repo.git("update-ref", `refs/chorus/checkpoints/${name}`, id);
}

function checkpoints(repo: TempRepo): string[] {
  const listed = repo.git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/chorus");
  return listed.split("\n").filter(Boolean);
}

describe("the checkpoints of old chat turns", () => {
  const git = createWorkspaceForTests();
  const { logger, entries } = recordingLogger();
  let repo: TempRepo;
  let rig: StreamRig;

  beforeEach(() => {
    entries.length = 0;
    repo = createRepo();
    rig = createStreamRig();
    rig.unitOfWork.run((tx) => {
      tx.putProject(aProject({ path: repo.dir }));
      tx.putThread(aThread({ id: "chat" }));
      const turn = { threadId: "chat", status: "completed" as const, endedAt: "2026-10-01" };
      tx.putRun(aRun({ ...turn, id: "old", ordinal: 1, checkpointRef: "chat/old" }));
      tx.putRun(aRun({ ...turn, id: "new", ordinal: 2, checkpointRef: "chat/new" }));
      tx.putRun(
        aRun({
          id: "open",
          threadId: "chat",
          ordinal: 3,
          status: "running",
          endedAt: null,
          checkpointRef: "chat/open",
        }),
      );
    });
    checkpointFrom(repo, "chat/old", 31);
    checkpointFrom(repo, "chat/new", 29);
    checkpointFrom(repo, "chat/open", 40);
    checkpointFrom(repo, "deleted-chat/turn", 400);
    checkpointFrom(repo, "team/run/check", 90);
    checkpointFrom(repo, "team/other", 90);
  });
  afterEach(removeTempDirs);

  function reclaim(dryRun: boolean): Promise<number> {
    return new OldCheckpoints({ ...rig, git, logger }).reclaim(NOW, dryRun);
  }

  it("are counted without a change on a dry run", async () => {
    const before = checkpoints(repo);
    expect(await reclaim(true)).toBe(2);
    expect(checkpoints(repo)).toEqual(before);
    expect(rig.store.getRun("old")?.checkpointRef).toBe("chat/old");
  });

  it("are deleted after thirty days, and the turn stops offering them", async () => {
    const sink = new RecordingSink();
    rig.hub.subscribe("thread:chat", null, sink);

    expect(await reclaim(false)).toBe(2);

    expect(checkpoints(repo)).toEqual(["chat/new", "chat/open", "team/other", "team/run/check"]);
    expect(["old", "new", "open"].map((id) => rig.store.getRun(id)?.checkpointRef)).toEqual([
      null,
      "chat/new",
      "chat/open",
    ]);
    const events = sink.frames.flatMap((frame) => (frame.kind === "event" ? [frame.event] : []));
    expect(events).toMatchObject([
      { type: "run.upserted", run: { id: "old", checkpointRef: null } },
    ]);
    expect(await reclaim(false)).toBe(0);
  });

  it("go together with the copies made before files were put back", async () => {
    checkpointFrom(repo, "chat/before-revert-1", 31);
    checkpointFrom(repo, "chat/before-revert-2", 29);
    expect(await reclaim(false)).toBe(3);
    expect(checkpoints(repo)).toContain("chat/before-revert-2");
    expect(checkpoints(repo)).not.toContain("chat/before-revert-1");
  });

  it("are counted once when two projects share a repository", async () => {
    repo.write("inner/file.txt", "1\n");
    rig.unitOfWork.run((tx) =>
      tx.putProject(aProject({ id: "project-2", path: `${repo.dir}/inner` })),
    );
    expect(await reclaim(true)).toBe(2);
  });

  it("are found in every project, past one that is no repository or is gone", async () => {
    const other = createRepo();
    checkpointFrom(other, "elsewhere/turn", 50);
    const paths = [createTempDir(), `${repo.dir}/missing`, other.dir];
    rig.unitOfWork.run((tx) =>
      paths.forEach((path, index) => tx.putProject(aProject({ id: `p${index}`, path }))),
    );
    expect(await reclaim(true)).toBe(3);
  });
});

describe("maintenance.reclaim", () => {
  afterEach(removeTempDirs);

  it("deletes old checkpoints only when asked to by name", async () => {
    const harness = await startAutomationHarness({ startBackgroundWork: false });
    const repo = createRepo();
    checkpointFrom(repo, "deleted-chat/turn", 31, Date.now());
    await harness.call("projects.add", { path: repo.dir });

    const reclaim = async (params: { dryRun?: boolean; deleteOldCheckpoints?: boolean }) =>
      (await harness.call("maintenance.reclaim", params)).oldCheckpoints;
    expect(await reclaim({})).toBe(1);
    expect(await reclaim({ dryRun: true, deleteOldCheckpoints: true })).toBe(1);
    expect(checkpoints(repo)).toHaveLength(1);

    expect(await reclaim({ deleteOldCheckpoints: true })).toBe(1);
    expect(checkpoints(repo)).toEqual([]);
    await harness.close();
  });
});
