import { mkdirSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const DONE = { type: "turn.terminal", status: "completed", sessionReusable: true } as const;

describe("putting the files of a chat back", () => {
  const rigs: ThreadTestRig[] = [];

  afterEach(async () => {
    for (const rig of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  /** A chat in the project's folder whose first turn has ended. */
  async function setUp() {
    const repo = createRepo();
    repo.write("settings.local", "before the turn\n");
    const git = createWorkspaceForTests();
    const clis: ScriptedCli[] = [];
    const rig = createThreadTestRig({
      git,
      adapterFactory: (profile, fallback) => ({
        ...fallback,
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => {
          const cli = new ScriptedCli();
          clis.push(cli);
          return cli.session();
        },
      }),
    });
    rigs.push(rig);
    const project = await rig.projects.addProject({ path: repo.dir });
    const begin = async (title: string, projectId = project.id, worktree: object | null = null) => {
      const count = clis.length;
      const { id: threadId } = await rig.threads.create({
        projectId,
        profileId: "claude",
        model: { model: "opus" },
        mode: "ask",
        title,
        worktree,
      });
      const { runId } = await rig.threads.send({
        threadId,
        text: "go",
        attachments: [],
        delivery: "queue",
      });
      await rig.waitFor(() => clis[count]?.sent.length === 1, WAIT_MS);
      const cli = clis[count]!;
      const end = async () => {
        cli.emit(DONE);
        await rig.waitFor(() => rig.store.getThread(threadId)?.status === "idle", WAIT_MS);
      };
      return { threadId, runId, cli, end };
    };
    const chat = await begin("Old chat");
    await chat.end();
    const revert = () => rig.threads.revert({ threadId: chat.threadId, runId: chat.runId });
    const note = () =>
      rig.store
        .listItems([chat.runId])
        .flatMap(({ item }) => (item.type === "notice" ? [item.text] : []))
        .join("\n");
    return { rig, repo, git, chat, begin, revert, note };
  }

  const editFiles = (repo: TempRepo) => {
    repo.write("README.md", "the owner's own edit\n");
    repo.write("draft.txt", "never committed\n");
    repo.write("secret.txt", "ignored since\n");
    repo.write("settings.local", "ignored since, then edited\n");
    repo.write(".gitignore", "secret.txt\nsettings.local\n");
  };

  it("keeps a copy of all it takes away, and says where it is", async () => {
    const { repo, git, chat, revert, note } = await setUp();
    editFiles(repo);
    await revert();

    expect(repo.exists("draft.txt")).toBe(false);
    expect(repo.exists("secret.txt")).toBe(false);
    const commit = /copy of the files as they were is in commit (\w{12})\b/.exec(note())?.[1] ?? "";
    expect(repo.git("show", `${commit}:README.md`)).toBe("the owner's own edit");
    expect(repo.git("show", `${commit}:draft.txt`)).toBe("never committed");
    expect(repo.git("show", `${commit}:secret.txt`)).toBe("ignored since");
    expect(repo.read("settings.local")).toBe("before the turn\n");
    expect(repo.git("show", `${commit}:settings.local`)).toBe("ignored since, then edited");
    expect(note()).toContain(`git restore --source=${commit} -- <file>`);
    repo.git("restore", `--source=${commit}`, "--", "draft.txt");
    expect(repo.read("draft.txt")).toBe("never committed\n");

    const names = (await git.listCheckpoints(repo.dir)).map(({ name }) => name);
    expect(names).toContainEqual(
      expect.stringMatching(new RegExp(`^${chat.threadId}/before-revert-`)),
    );
  });

  it.runIf(process.platform === "win32")(
    "leaves the owner's files behind a link alone, and names the link",
    async () => {
      const { repo, revert, note } = await setUp();
      const owners = repoAt(createTempDir("chorus owner "));
      owners.write("photo.jpg", "the only one\n");
      symlinkSync(owners.dir, join(repo.dir, "photos"), "junction");
      repo.write("photos/new.jpg", "made in the turn\n");
      repo.write("draft.txt", "made in the turn\n");

      await revert();

      expect(owners.read("photo.jpg")).toBe("the only one\n");
      expect(owners.read("new.jpg")).toBe("made in the turn\n");
      expect(repo.exists("photos")).toBe(false);
      expect(repo.exists("draft.txt")).toBe(false);
      expect(note()).toContain(
        "Links made since then were taken away, but nothing was changed where they led: photos (to ",
      );
      expect(note()).toContain(basename(owners.dir));
    },
  );

  it("changes nothing when the copy cannot be made", async () => {
    const { repo, git, revert, note } = await setUp();
    editFiles(repo);
    vi.spyOn(git, "createCheckpoint").mockRejectedValue(new Error("no space left on device"));

    await expect(revert()).rejects.toThrow("no space left on device");
    expect(repo.read("draft.txt")).toBe("never committed\n");
    expect(note()).toBe("");
  });

  it("is refused while another chat is at work in that folder, and names it", async () => {
    const { repo, begin, revert } = await setUp();
    const other = await begin("Fix the parser");
    repo.write("by-other.txt", "half done\n");
    const refusal =
      'The chat "Fix the parser" is at work in the same files, and what it did there would be undone. Wait for it, or stop it, before putting the files back.';
    await expect(revert()).rejects.toThrow(refusal);

    other.cli.emit({ type: "background.updated", pendingCount: 1, agentCount: 1 });
    await other.end();
    await expect(revert()).rejects.toThrow(refusal);
    expect(repo.read("by-other.txt")).toBe("half done\n");

    other.cli.emit({ type: "background.updated", pendingCount: 0 });
    await vi.waitFor(revert, WAIT_MS);
    expect(repo.exists("by-other.txt")).toBe(false);
  });

  it("lets turns of the same repository begin only once the files are back, and tells its own", async () => {
    const { rig, repo, git, chat, begin, revert } = await setUp();
    const other = await begin("Fix the parser");
    await other.end();
    repo.write("draft.txt", "never committed\n");
    const { createCheckpoint, restoreCheckpoint, isRepository } = { ...git };
    const steps: string[] = [];
    const say = (threadId: string) =>
      rig.threads.send({ threadId, text: "next", attachments: [], delivery: "queue" });
    vi.spyOn(git, "createCheckpoint").mockImplementation(async (...args) => {
      const commit = await createCheckpoint(...args);
      if (args[1].includes("/before-revert-")) await say(other.threadId);
      return commit;
    });
    // The first thing a turn asks of git, so one that does not wait is seen at once.
    vi.spyOn(git, "isRepository").mockImplementation((folder) => {
      steps.push("a turn begins");
      return isRepository(folder);
    });
    vi.spyOn(git, "restoreCheckpoint").mockImplementation(async (...args) => {
      await say(chat.threadId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const result = await restoreCheckpoint(...args);
      steps.push("the files are back");
      return result;
    });

    await revert();

    expect(repo.exists("draft.txt")).toBe(false);
    await rig.waitFor(() => other.cli.sent.length === 2 && chat.cli.sent.length === 2, WAIT_MS);
    expect(steps).toEqual(["the files are back", "a turn begins", "a turn begins"]);
    expect(chat.cli.sent[1]).toMatch(/^The owner put the files back to their state before turn 1/);
    const [own] = rig.store.listRuns(chat.threadId, { limit: 1 });
    expect(
      repo.git("ls-tree", "--name-only", `refs/chorus/checkpoints/${own?.checkpointRef}`),
    ).toBe("README.md\nsettings.local");
  });

  it("counts a chat in a folder of the same repository, but not one in its own worktree", async () => {
    const { rig, repo, begin, revert } = await setUp();
    await begin("On its own", undefined, {});
    await revert();

    mkdirSync(join(repo.dir, "packages", "ui"), { recursive: true });
    const inside = await rig.projects.addProject({ path: join(repo.dir, "packages", "ui") });
    await begin("Inside", inside.id);
    await expect(revert()).rejects.toThrow('The chat "Inside" is at work in the same files');
  });
});
