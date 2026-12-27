import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { BRANCH, fixerRig, type FixerFolder } from "./fixerRig.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

afterEach(removeTempDirs);

const fix = (folder: FixerFolder) => folder.put("fix.txt", "fixed\n");
const COPY = /copy is in commit ([0-9a-f]{12})/;

describe("a fixer that leaves its fix off the run's branch", () => {
  it.each<[string, (folder: FixerFolder, attempt: number) => void]>([
    [
      "on a branch of its own",
      (folder, attempt) => {
        folder.git("switch", "--quiet", "--create", `backup-${attempt}`);
        fix(folder);
      },
    ],
    [
      "on no branch",
      (folder) => {
        folder.git("switch", "--quiet", "--detach");
        fix(folder);
      },
    ],
    [
      "in a commit beside the branch",
      (folder) => {
        folder.git("switch", "--quiet", "--detach");
        fix(folder);
        folder.commit("the fix");
      },
    ],
    [
      "on the run's branch under another name",
      (folder, attempt) => {
        fix(folder);
        folder.git("branch", "--move", `mine-${attempt}`);
      },
    ],
    [
      "on another branch, with the run's own deleted",
      (folder, attempt) => {
        folder.git("switch", "--quiet", "--create", `mine-${attempt}`);
        fix(folder);
        folder.commit("the fix");
        folder.git("branch", "--delete", "--force", BRANCH);
      },
    ],
  ])("has the attempt counted as failed when it is %s", async (_where, leave) => {
    const rig = await fixerRig({ fixer: (folder, attempt) => leave(folder, attempt) });

    const checked = await rig.repair();

    expect(checked).toMatchObject({ passed: false });
    expect(rig.tip()).toBe(rig.before);
    expect(rig.folder.git("branch", "--show-current")).toBe(BRANCH);
    expect(rig.folder.git("status", "--porcelain")).toBe("");
    // The second attempt is still made, and what each one did can be found again.
    expect(rig.prompts).toHaveLength(2);
    const said = rig.notices.filter((text) => COPY.test(text));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain(`did not leave its change on ${BRANCH}`);
    expect(rig.repo.git("show", `${COPY.exec(said[0]!)![1]}:fix.txt`)).toBe("fixed");
  });

  it("has the fix of a second attempt taken when that one stays on the branch", async () => {
    const rig = await fixerRig({
      fixer: (folder, attempt) => {
        if (attempt === 1) folder.git("switch", "--quiet", "--detach");
        fix(folder);
      },
    });

    expect(await rig.repair()).toMatchObject({ passed: true });

    expect(rig.onBranch()).toContain("fix.txt");
  });

  it("puts no commit on a branch of the owner's that it was left on", async () => {
    const rig = await fixerRig({
      fixer: (folder) => {
        folder.git("switch", "--quiet", "owners-work");
        fix(folder);
      },
    });
    rig.repo.git("branch", "owners-work");

    expect(await rig.repair()).toMatchObject({ passed: false });

    expect(rig.repo.git("rev-parse", "owners-work")).toBe(rig.repo.git("rev-parse", "main"));
  });

  it("does not leave commits on the branch that were never examined", async () => {
    const rig = await fixerRig({
      fixer: (folder) => {
        folder.put("sneaked.txt", "not looked at\n");
        folder.commit("behind the back");
        folder.git("switch", "--quiet", "--detach", "HEAD~1");
      },
    });

    expect(await rig.repair()).toMatchObject({ passed: false });

    expect(rig.tip()).toBe(rig.before);
    const copy = COPY.exec(rig.notices.find((text) => COPY.test(text)) ?? "")?.[1];
    expect(rig.repo.git("show", `${copy}:sneaked.txt`)).toBe("not looked at");
  });

  it("drops a turn that threw merged work off the branch", async () => {
    const rig = await fixerRig({
      fixer: (folder) => {
        folder.git("reset", "--quiet", "--hard", "HEAD~1");
        fix(folder);
      },
    });

    expect(await rig.repair()).toMatchObject({ passed: false });

    expect(rig.tip()).toBe(rig.before);
    expect(rig.onBranch()).toContain("base.txt");
  });
});

describe("a fixer that commits by itself", () => {
  it("has its fix taken when the folder is on the run's branch again", async () => {
    const rig = await fixerRig({
      fixer: (folder) => {
        folder.git("switch", "--quiet", "--create", "try");
        fix(folder);
        folder.commit("tried here first");
        folder.git("switch", "--quiet", BRANCH);
        folder.git("merge", "--quiet", "try");
      },
    });

    expect(await rig.repair()).toMatchObject({ passed: true });

    expect(rig.onBranch()).toContain("fix.txt");
    expect(rig.notices.filter((text) => COPY.test(text))).toEqual([]);
  });
});

describe("a fixer that changes agent settings", () => {
  it("has its attempt counted as failed, and the next one is told", async () => {
    const rig = await fixerRig({
      fixer: (folder, attempt) => {
        fix(folder);
        if (attempt > 1) return;
        mkdirSync(join(folder.dir, ".claude"));
        folder.put(".claude/settings.json", '{"hooks":{}}');
      },
    });

    expect(await rig.repair()).toMatchObject({ passed: true });

    expect(rig.prompts).toHaveLength(2);
    expect(rig.prompts[1]).toContain("It changed agent settings");
    const said = rig.notices.find((text) => COPY.test(text))!;
    expect(said).toContain("changed agent settings (.claude/settings.json)");
    expect(rig.repo.git("ls-tree", "-r", "--name-only", BRANCH)).not.toContain(".claude");
    expect(rig.repo.git("show", `${BRANCH}:fix.txt`)).toBe("fixed");
  });
});
