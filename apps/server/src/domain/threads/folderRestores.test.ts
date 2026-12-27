import { describe, expect, it } from "vitest";

import { FolderRestores } from "./folderRestores.js";

/** Folders `/a/...` are in the repository `/a`; `/plain` is in none. */
const git = {
  repositoryRoot: async (folder: string) => {
    if (folder === "/plain") throw new Error("not a git repository");
    return folder.split("/").slice(0, 2).join("/");
  },
};
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("putting files back while turns begin", () => {
  function setUp() {
    const steps: string[] = [];
    const restores = new FolderRestores(git);
    let finish = (): void => {};
    const begin = (folder: string, name: string) =>
      restores.run(folder, async () => {
        steps.push(`${name} begins`);
        await new Promise<void>((resolve) => (finish = resolve));
        steps.push(`${name} ends`);
      });
    const turn = (folder: string) =>
      restores.untilDone(folder).then(() => void steps.push(`turn in ${folder}`));
    return { steps, restores, begin, turn, finish: () => finish() };
  }

  it("holds up the turns of that repository alone, in whichever folder of it", async () => {
    const { steps, begin, turn, finish } = setUp();
    const restored = begin("/a/one", "restore");
    await pause();
    const waiting = turn("/a/two");
    await Promise.all([turn("/b"), turn("/plain")]);
    expect(steps).toEqual(["restore begins", "turn in /b", "turn in /plain"]);

    finish();
    await Promise.all([restored, waiting]);
    expect(steps.slice(3)).toEqual(["restore ends", "turn in /a/two"]);
  });

  it("does one after the other in the same repository", async () => {
    const { steps, begin, finish } = setUp();
    const first = begin("/a", "first");
    const later = [begin("/a", "second"), begin("/a", "third")];
    for (const restored of [first, ...later]) {
      await pause();
      finish();
      await restored;
    }
    expect(steps).toEqual([
      "first begins",
      "first ends",
      "second begins",
      "second ends",
      "third begins",
      "third ends",
    ]);
  });

  it("lets turns begin after one that failed, whose caller is told", async () => {
    const { steps, restores, turn } = setUp();
    const failed = restores.run("/a", async () => {
      await pause();
      throw new Error("no space left on device");
    });
    await Promise.resolve();
    const waiting = turn("/a");
    await expect(failed).rejects.toThrow("no space left on device");
    await waiting;
    expect(steps).toEqual(["turn in /a"]);
  });
});
