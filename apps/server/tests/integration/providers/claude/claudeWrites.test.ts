import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { RuntimeRequest } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { writeDiff } from "@/infrastructure/providers/claude/claudeEdits.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { ScriptedClaude } from "@tests/support/scriptedClaude.js";

import { profile } from "./replaySession.js";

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

  it("is on the card that asks the owner", async () => {
    const { cwd } = project();
    writeFileSync(join(cwd, "made.txt"), "mine\n");
    const cli = new ScriptedClaude();
    let sequence = 0;
    const adapter = createClaudeAdapter(
      profile(),
      depsStub({ spawn: () => cli, newId: () => `control-${(sequence += 1)}` }),
    );
    const session = await adapter.open({ cwd, model: { model: "haiku" }, mode: "ask" });
    await session.startTurn({ text: "write it", attachments: [] });
    cli.askToWrite("task-1", "agent-1", "ask-1");
    let asked: RuntimeRequest | undefined;
    for await (const event of session.events) {
      if (event.type !== "request.opened") continue;
      asked = event.request;
      break;
    }
    await session.close();
    expect(asked).toMatchObject({
      title: "Write",
      diff: expect.stringContaining("@@ Replaces the file\n-mine\n+hello") as string,
    });
  });

  it("is not read through a link that leaves the project", async () => {
    const { root, cwd } = project();
    symlinkSync(join(root, "private"), join(cwd, "linked"), "junction");
    const diff = await writeDiff(join(cwd, "linked", "key.txt"), "mine\n", cwd);
    expect(diff).toContain("Replaces any file there now\n+mine\n");
    expect(diff).not.toContain("secret");
  });
});
