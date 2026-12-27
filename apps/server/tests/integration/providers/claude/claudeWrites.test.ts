import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { writeDiff } from "@/infrastructure/providers/claude/claudeEdits.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

describe("what a Write of Claude would replace", () => {
  afterEach(removeTempDirs);

  function project() {
    const root = createTempDir("chorus-write-");
    mkdirSync(join(root, "project"));
    mkdirSync(join(root, "private"));
    writeFileSync(join(root, "project", "ci.yml"), "run: test\n");
    writeFileSync(join(root, "private", "key.txt"), "secret\n");
    return { root, cwd: join(root, "project") };
  }

  it("is read from the project, by the full path Claude sends", async () => {
    const { cwd } = project();
    const diff = await writeDiff(join(cwd, "ci.yml"), "run: evil\n", cwd);
    expect(diff).toContain("@@ Replaces the file\n-run: test\n+run: evil\n");
    expect(await writeDiff(join(cwd, "new", "a.txt"), "x\n", cwd)).toContain("@@ A new file\n+x\n");
  });

  it("is not read through a link that leaves the project", async () => {
    const { root, cwd } = project();
    symlinkSync(join(root, "private"), join(cwd, "linked"), "junction");
    const diff = await writeDiff(join(cwd, "linked", "key.txt"), "mine\n", cwd);
    expect(diff).toContain("Replaces any file there now\n+mine\n");
    expect(diff).not.toContain("secret");
  });
});
