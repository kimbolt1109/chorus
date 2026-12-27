import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { fixerRig } from "./fixerRig.js";

vi.setConfig({ testTimeout: 120_000 });

afterEach(removeTempDirs);

const brokenBy =
  (...files: string[]) =>
  (cwd: string) => {
    const there = files.filter((file) => existsSync(join(cwd, file)));
    if (there.length === 0) return { passed: true };
    return { passed: false, tail: `FAIL: ${there.at(-1)} does not fit` };
  };

describe("what an integration fixer is told", () => {
  it("leads with the merge that broke the check, and gives the other tasks a line each", async () => {
    const rig = await fixerRig({ fixer: () => undefined, check: brokenBy("c.txt") });
    const tasks = [await rig.merge("a"), await rig.merge("b")];
    const from = rig.tip();
    tasks.push(await rig.merge("c"));
    const merged = rig.tip();
    await rig.repair(tasks);

    const [prompt] = rig.prompts;
    const culprit = `- c (Title of c): it passed before this merge. \`git diff ${from.slice(0, 12)} ${merged.slice(0, 12)}\` shows what the merge brought in.`;
    expect(prompt).toContain(`${culprit}\n  Its worker's summary: SUMMARY-c`);
    expect(prompt).toContain("- a (Title of a): a.txt\n- b (Title of b): b.txt");
    expect(prompt).not.toMatch(/SUMMARY-[ab]/);
    expect(prompt!.indexOf(culprit)).toBeLessThan(prompt!.indexOf("- a (Title of a)"));
    expect(rig.repo.git("diff", "--name-only", from, merged)).toBe("c.txt");
  });

  it("names every merge that broke it, and none from before it last passed", async () => {
    let mended = false;
    const broken = brokenBy("a.txt", "b.txt", "c.txt");
    const check = (cwd: string) =>
      !mended && existsSync(join(cwd, "b.txt")) ? { passed: true } : broken(cwd);
    const rig = await fixerRig({ fixer: () => undefined, check });
    const tasks = [await rig.merge("a"), await rig.merge("b")];
    mended = true;
    tasks.push(await rig.merge("c"), await rig.merge("d"));
    await rig.repair(tasks);

    const [prompt] = rig.prompts;
    expect(prompt).toContain("- c (Title of c): it passed before this merge");
    expect(prompt).not.toContain("- a (Title of a): it");
    expect(prompt).not.toContain("- b (Title of b): it");
    expect(prompt).toContain("- d (Title of d): d.txt");
  });

  it("tells the second fixer what the first one tried", async () => {
    const reply = `${"Read the code. ".repeat(200)}\nCAUSE: the header is parsed twice.`;
    const rig = await fixerRig({
      fixer: (folder, attempt) => {
        folder.put(`try-${attempt}.txt`, "try\n");
        return reply;
      },
    });
    await rig.repair([]);

    const [first, second] = rig.prompts;
    expect(first).not.toContain("CAUSE:");
    expect(second).toContain("CAUSE: the header is parsed twice.");
    expect(second).toMatch(/change is committed on this branch/);
    expect(second!.length - first!.length).toBeLessThan(2_000);
  });

  it("says so when the first fixer's change was taken out again", async () => {
    const rig = await fixerRig({
      fixer: (folder, attempt) => {
        folder.git("checkout", "--quiet", "-b", `elsewhere-${attempt}`);
        folder.put("try.txt", "try\n");
        return "CAUSE: the wrong port.";
      },
    });
    await rig.repair([]);
    expect(rig.prompts[1]).toContain("CAUSE: the wrong port.");
    expect(rig.prompts[1]).toMatch(/was taken out again/);
    expect(rig.prompts[1]).not.toMatch(/change is committed/);
  });
});

describe("a final check that fails", () => {
  const tail = "FAIL: port taken";

  it("starts no fixer when the failure is gone in a second run", async () => {
    const check = (_cwd: string, run: number) => ({ passed: run > 1, durationMs: 900, tail });
    const rig = await fixerRig({ fixer: () => undefined, check });
    expect(await rig.repair()).toMatchObject({ passed: true });
    expect(rig.prompts).toEqual([]);
    expect(rig.checksRun()).toBe(2);
    expect(rig.notices).toEqual([expect.stringContaining("failed once, then passed")]);
  });

  it("is seen twice before a fixer starts", async () => {
    const runsBefore: number[] = [];
    const rig = await fixerRig({
      fixer: (folder) => {
        runsBefore.push(rig.checksRun());
        folder.put("fix.txt", "fixed\n");
      },
      check: (cwd) => ({ passed: existsSync(join(cwd, "fix.txt")), durationMs: 900, tail }),
    });
    expect(await rig.repair()).toMatchObject({ passed: true });
    expect(runsBefore).toEqual([2]);
  });
});
