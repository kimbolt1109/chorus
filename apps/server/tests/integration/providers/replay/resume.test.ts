import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  closeAndDrain,
  makeAdapter,
  makeWorkspace,
  openHarness,
  removeWorkspaces,
  type Harness,
} from "./replayHarness.js";
import { fixPrompt, OUTLINE_TASK, VERIFY_TASK, workerPrompt } from "./teamPrompts.js";

afterEach(() => {
  removeWorkspaces();
});

async function play(harness: Harness, prompt: string): Promise<void> {
  const finished = harness.tap.terminals().length + 1;
  await harness.session.startTurn({ text: prompt, attachments: [] });
  await harness.tap.waitForTerminals(finished);
}

function nativeIdOf(harness: Harness): string {
  const id = harness.session.nativeSessionId();
  if (id === null) throw new Error("the replay session reported no native session id");
  return id;
}

function read(cwd: string, name: string): string {
  return readFileSync(join(cwd, name), "utf8");
}

describe("what a replay session remembers across resume and fork", () => {
  it("keeps the remembered task when the session is closed and resumed", async () => {
    const adapter = makeAdapter();
    const cwd = makeWorkspace();
    const first = await openHarness({ using: adapter, cwd });
    await play(first, workerPrompt(OUTLINE_TASK));
    expect(read(cwd, "outline.txt")).toContain("task outline");
    expect(read(cwd, "outline.txt")).not.toContain("after review");
    await closeAndDrain(first);

    const resumed = await openHarness({
      using: adapter,
      cwd,
      resume: { nativeSessionId: nativeIdOf(first), fork: false },
    });
    await play(resumed, fixPrompt());
    await closeAndDrain(resumed);

    expect(read(cwd, "outline.txt")).toContain("after review");
    expect(existsSync(join(cwd, "result.txt"))).toBe(false);
    expect(sessionContractViolations(first.tap.events, { turns: 1 })).toEqual([]);
    expect(sessionContractViolations(resumed.tap.events, { turns: 1 })).toEqual([]);
  });

  it("resumes an id from an earlier process with empty memory and does not reject it", async () => {
    const cwd = makeWorkspace();
    const resumed = await openHarness({
      cwd,
      resume: { nativeSessionId: "from-last-run", fork: false },
    });
    await play(resumed, fixPrompt());
    await closeAndDrain(resumed);

    expect(resumed.session.nativeSessionId()).toBe("from-last-run");
    expect(read(cwd, "result.txt")).toContain("after review");
    expect(existsSync(join(cwd, "outline.txt"))).toBe(false);
    expect(sessionContractViolations(resumed.tap.events, { turns: 1 })).toEqual([]);
  });

  it("copies the remembered task into a fork", async () => {
    const adapter = makeAdapter();
    const cwd = makeWorkspace();
    const source = await openHarness({ using: adapter, cwd });
    await play(source, workerPrompt(OUTLINE_TASK));
    await closeAndDrain(source);

    const fork = await openHarness({
      using: adapter,
      cwd,
      resume: { nativeSessionId: nativeIdOf(source), fork: true },
    });
    await play(fork, fixPrompt());
    await closeAndDrain(fork);

    expect(nativeIdOf(fork)).not.toBe(nativeIdOf(source));
    expect(read(cwd, "outline.txt")).toContain("after review");
    expect(existsSync(join(cwd, "result.txt"))).toBe(false);
    expect(sessionContractViolations(source.tap.events, { turns: 1 })).toEqual([]);
    expect(sessionContractViolations(fork.tap.events, { turns: 1 })).toEqual([]);
  });

  it("lets a fork diverge from its source after the copy", async () => {
    const adapter = makeAdapter();
    const cwd = makeWorkspace();
    const source = await openHarness({ using: adapter, cwd });
    await play(source, workerPrompt(OUTLINE_TASK));
    const fork = await openHarness({
      using: adapter,
      cwd,
      resume: { nativeSessionId: nativeIdOf(source), fork: true },
    });

    await play(fork, workerPrompt(VERIFY_TASK));
    await play(source, fixPrompt());
    expect(read(cwd, "outline.txt")).toContain("after review");
    expect(read(cwd, "verify.txt")).not.toContain("after review");

    await play(fork, fixPrompt());
    expect(read(cwd, "verify.txt")).toContain("after review");
    await closeAndDrain(source);
    await closeAndDrain(fork);

    expect(existsSync(join(cwd, "result.txt"))).toBe(false);
    expect(sessionContractViolations(source.tap.events, { turns: 2 })).toEqual([]);
    expect(sessionContractViolations(fork.tap.events, { turns: 2 })).toEqual([]);
  });
});
