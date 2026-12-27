import { afterEach, describe, expect, it, vi } from "vitest";

import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import { GitError } from "@/infrastructure/git-core/gitError.js";
import { createStepClock } from "@tests/support/backends.js";
import { createRepo, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";
import { openStoreOnSmallDisk } from "@tests/support/smallDisk.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const DONE = { type: "turn.terminal", status: "completed", sessionReusable: true } as const;

/** Small writes still fit into the pages a full disk leaves, until those are used up. */
async function useUpLastPages(write: (text: string) => Promise<unknown>): Promise<void> {
  for (let count = 0; count < 1_000; count += 1) {
    const error = await write(`chat ${count}`).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    if (error instanceof StoreRefusedError) return;
    if (error !== null) throw error;
  }
  throw new Error("the disk never got full");
}

describe("putting the files back when that meets a fault", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A chat whose first turn has ended, and a file that nobody committed. */
  async function setUp() {
    const clock = createStepClock();
    const disk = openStoreOnSmallDisk(clock);
    const repo = createRepo();
    const git = createWorkspaceForTests();
    const cli = new ScriptedCli();
    const rig = createThreadTestRig({
      clock,
      store: disk.store,
      git,
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => cli.session(),
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: repo.dir });
    const { id: threadId } = await rig.threads.create({
      projectId: project.id,
      profileId: "claude",
      model: { model: "opus" },
      mode: "ask",
      worktree: null,
    });
    const send = async (text: string) => {
      const sent = { threadId, text, attachments: [], delivery: "queue" as const };
      return (await rig.threads.send(sent)).runId;
    };
    const until = (check: () => boolean) => rig.waitFor(check, WAIT_MS);
    const runId = await send("go");
    await until(() => cli.sent.length === 1);
    cli.emit(DONE);
    await until(() => rig.store.getThread(threadId)?.status === "idle");
    repo.write("draft.txt", "never committed\n");

    const revert = () => rig.threads.revert({ threadId, runId });
    const notices = () =>
      rig.store
        .listItems([runId])
        .flatMap(({ item }) => (item.type === "notice" ? [item.text] : []));
    const draftIn = (text: string | undefined) => {
      const commit = /as they were is in commit (\w{12})\b/.exec(text ?? "")?.[1] ?? "none";
      return repo.git("show", `${commit}:draft.txt`);
    };
    return { rig, disk, repo, git, cli, threadId, send, until, revert, notices, draftIn };
  }

  it("names the copy and tells the agent once there is room, when the disk was full", async () => {
    const { rig, disk, repo, cli, threadId, send, until, revert, notices, draftIn } = await setUp();
    disk.fill();
    await useUpLastPages((title) => rig.threads.update({ threadId, patch: { title } }));

    await revert();
    expect(repo.exists("draft.txt")).toBe(false);
    disk.makeRoom();
    await send("go on");

    expect(notices()).toHaveLength(1);
    expect(draftIn(notices()[0])).toBe("never committed");
    await until(() => cli.sent.length === 2);
    expect(cli.sent[1]).toMatch(
      /^The owner put the files back to their state before turn 1, .+go on$/s,
    );
    expect(rig.store.getThread(threadId)?.fileRestores).toEqual([
      { toOrdinal: 1, afterOrdinal: 1 },
    ]);
  });

  it("names the copy in the error and in the chat when it breaks off, and tells the agent", async () => {
    const { rig, repo, git, cli, threadId, send, until, revert, notices, draftIn } = await setUp();
    const { restoreCheckpoint } = { ...git };
    vi.spyOn(git, "restoreCheckpoint").mockImplementationOnce(async (...args) => {
      await restoreCheckpoint(...args);
      throw new GitError("Could not remove server.log while restoring the checkpoint");
    });

    const error = await revert().catch((thrown: unknown) => thrown);
    expect(repo.exists("draft.txt")).toBe(false);
    expect(error).toMatchObject({ code: "internal" });
    const { message } = error as Error;
    expect(message).toMatch(/^Could not remove server\.log while restoring the checkpoint\. /);
    expect(draftIn(message)).toBe("never committed");

    expect(notices()).toEqual([expect.stringMatching(/before turn 1 broke off: Could not remove/)]);
    expect(draftIn(notices()[0])).toBe("never committed");
    // Which of the changes are gone is not known, so no turn counts as undone.
    expect(rig.store.getThread(threadId)?.fileRestores).toBeUndefined();
    await send("go on");
    await until(() => cli.sent.length === 2);
    expect(cli.sent[1]).toMatch(
      /^The owner tried to put the files back to their state before turn 1, .+go on$/s,
    );
  });

  it("changes nothing when a message was sent just before it", async () => {
    const { rig, repo, git, cli, send, until, revert, notices } = await setUp();
    const { repositoryRoot } = { ...git };
    vi.spyOn(git, "repositoryRoot").mockImplementationOnce(async (folder) => {
      await send("go on");
      return repositoryRoot(folder);
    });

    await expect(revert()).rejects.toThrow("Stop the running turn before putting the files back");
    expect(repo.read("draft.txt")).toBe("never committed\n");
    expect(notices()).toEqual([]);
    await until(() => cli.sent.length === 2);
    cli.emit(DONE);
    await until(() => rig.store.listUnfinishedRuns().length === 0);
  });
});
