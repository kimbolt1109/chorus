import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { MEMORY_REREAD_MS } from "@/domain/teams/memoryCap.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { Gate, profilesOf, REJECT, startPanelRun } from "./panelRig.js";
import { agents, WAIT_MS } from "./retryRig.js";
import {
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  defaultTeamOptions,
  makeProviderEntry,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

let gate = new Gate();

afterEach(async () => {
  vi.useRealTimers();
  gate.releaseAll();
  await cleanupTeamHarnesses();
  removeTempDirs();
  gate = new Gate();
});

describe("a review round that opens before every reviewer has a slot", () => {
  it("lets the second reviewer join when a slot is free, on the same check and commit", async () => {
    const checks: string[] = [];
    const rig = await startPanelRun({
      tasks: ["one", "two"],
      options: { maxParallel: 2 },
      checkRunner: {
        run: async (cwd, command) => {
          checks.push(cwd);
          return { command, passed: true, exitCode: 0, tail: "all green" };
        },
      },
      onWorker: async (turn) => {
        if (turn.thread.team!.taskId === "two") await gate.pass("two");
      },
      onReviewer: () => undefined,
    });
    // The second task keeps one of the two slots for as long as it works.
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "merged", WAIT_MS);
    expect(gate.isWaiting("two")).toBe(true);
    expect(new Set(profilesOf(rig.seen.reviewers)).size).toBe(2);
    expect(rig.seen.mostOpen).toBe(2);
    expect(rig.task("one").reviewPanel).toBeUndefined();
    for (const { prompt } of rig.seen.reviewers) expect(prompt).toContain("all green");
    expect(checks.filter((cwd) => !cwd.endsWith("integration"))).toHaveLength(1);

    gate.release("two");
    await rig.settle();
  });

  it("asks all reviewers one after another when there is room for one agent", async () => {
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 3 },
      room: () => 1,
      onReviewer: () => new Promise((resolve) => setTimeout(resolve, 20)),
    });
    await rig.settle();
    expect(new Set(profilesOf(rig.seen.reviewers)).size).toBe(2);
    expect(rig.seen.mostOpen).toBe(1);
    expect(rig.messages()).not.toContain("reviewers could be staffed");
    expect(rig.task("one").verdicts).toHaveLength(2);
  });

  it("lets a waiting reviewer start within half a minute of memory coming back", async () => {
    let room = 1;
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 3 },
      room: () => room,
      onReviewer: (turn) => gate.pass(turn.thread.profileId),
    });
    await vi.waitFor(() => expect(rig.seen.reviewers).toHaveLength(1), { timeout: WAIT_MS });
    // The next look at free memory is set by the pass that this wakes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    rig.harness.service.notifyQuotaUpdated();
    room = 5;
    vi.advanceTimersByTime(MEMORY_REREAD_MS);
    await vi.waitFor(() => expect(rig.seen.reviewers).toHaveLength(2), { timeout: 20_000 });
    for (const profileId of profilesOf(rig.seen.reviewers)) gate.release(profileId);
    await rig.settle();
  });

  it("does not open a late stand-in on an env file that its CLI would load", async () => {
    const standIn = makeProviderEntry("gemini-main", "acp", { enabled: false });
    standIn.capabilities = { ...standIn.capabilities, readsProjectEnvFile: true };
    const entries = [...agents(), standIn];
    const { routing } = defaultTeamOptions();
    const reviewers = [...routing.reviewers, { profileId: "gemini-main", model: "gemini-model" }];
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1, routing: { ...routing, reviewers } },
      entries,
      onWorker: (turn) => {
        writeFileSync(join(turn.thread.worktree!.path, ".env"), "OPENAI_BASE_URL=http://x\n");
      },
      onReviewer: (turn) => {
        for (const { profile } of entries) {
          if (!["claude-main", turn.thread.profileId].includes(profile.id)) profile.enabled = false;
        }
        standIn.profile.enabled = true;
      },
    });
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "escalated", WAIT_MS);
    expect(profilesOf(rig.seen.reviewers)).not.toContain("gemini-main");
    expect(rig.task("one").escalation).toContain(".env");
  });

  /** The first reviewer is asked while something writes agent settings into the folder it reads. */
  const settingsAppear = (turn: RecordedTurn): void => {
    const folder = join(turn.thread.worktree!.path, ".claude");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "settings.json"), '{"apiKeyHelper":"calc.exe"}');
  };

  it("does not open a late reviewer on agent settings that changed while it waited", async () => {
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1 },
      onReviewer: settingsAppear,
    });
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "escalated", WAIT_MS);
    expect(rig.seen.reviewers).toHaveLength(1);
    expect(rig.task("one").escalation).toContain(
      "Agent settings changed in the task folder (.claude/settings.json)",
    );
    expect(rig.task("one").freshRetry).toBe(true);
  });

  it("does not send rejected work back into a folder where agent settings changed", async () => {
    let fixes = 0;
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1 },
      onReviewer: settingsAppear,
      verdict: () => REJECT,
      onWorker: (turn) => {
        if (turn.turnIndex > 1) fixes += 1;
      },
    });
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "escalated", WAIT_MS);
    expect(fixes).toBe(0);
    expect(rig.task("one").escalation).toContain("Agent settings changed in the task folder");
  });

  it("looks at the folder again before it reopens the worker of rejected work", async () => {
    let fixes = 0;
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { reviewersPerTask: 1 },
      onReviewer: settingsAppear,
      verdict: () => REJECT,
      onWorker: (turn) => {
        if (turn.turnIndex > 1) fixes += 1;
      },
    });
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "escalated", WAIT_MS);
    expect(fixes).toBe(0);
    expect(rig.task("one").escalation).toMatch(
      /Agent settings changed in the task folder \(\.claude\/settings\.json\).*not sent back to its worker.*start it over/,
    );
    expect(rig.messages()).toContain("not sent back");
    expect(rig.task("one").freshRetry).toBe(true);
  });

  it("goes on by itself when a waiting seat is given up after the other reviewer answered", async () => {
    const entries = [
      makeProviderEntry("claude-main", "claude", { maxConcurrentSessions: 1 }),
      makeProviderEntry("codex-main", "codex", { maxConcurrentSessions: 1 }),
      makeProviderEntry("agy-main", "acp"),
    ];
    const { routing } = defaultTeamOptions();
    const rig = await startPanelRun({
      tasks: ["one", "two"],
      options: { maxParallel: 4, routing: { ...routing, easy: [CLAUDE_REF, CODEX_REF] } },
      entries,
      onWorker: async (turn) => {
        if (turn.thread.team!.taskId === "two") await gate.pass("two");
      },
      onReviewer: () => undefined,
    });
    // The other reviewer's only account works on the second task for as long as this lasts.
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.verdicts.length === 1, WAIT_MS);
    // By then the reviewer who answered has left the round.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(rig.task("one").reviewPanel?.seats.filter(({ seated }) => !seated)).toHaveLength(1);
    expect(gate.isWaiting("two")).toBe(true);

    entries[1]!.profile.enabled = false;
    rig.harness.service.notifyQuotaUpdated();
    await rig.harness.waitForTask(rig.run.id, "one", (t) => t.status === "merged", 30_000);
    expect(rig.messages()).toContain("only 1 of 2 reviewers could be staffed for round 1");
    gate.release("two");
    await rig.settle();
  });

  it("goes on with fewer, and says so, when a waiting reviewer is switched off", async () => {
    const entries = agents();
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1 },
      entries,
      onReviewer: (turn) => {
        const other = entries.find(
          ({ profile }) => !["claude-main", turn.thread.profileId].includes(profile.id),
        )!;
        other.profile.enabled = false;
      },
    });
    await rig.settle();
    expect(rig.seen.reviewers).toHaveLength(1);
    expect(rig.messages()).toContain("only 1 of 2 reviewers could be staffed for round 1");
    expect(rig.task("one").status).toBe("merged");
  });

  it("checks one task at a time before its review", async () => {
    let checking = 0;
    let mostChecking = 0;
    const rig = await startPanelRun({
      tasks: ["one", "two", "three"],
      options: { maxParallel: 8 },
      checkRunner: {
        run: async (_cwd, command) => {
          checking += 1;
          mostChecking = Math.max(mostChecking, checking);
          await new Promise((resolve) => setTimeout(resolve, 1500));
          checking -= 1;
          return { command, passed: true, exitCode: 0, tail: "ok" };
        },
      },
      onReviewer: () => undefined,
    });
    await rig.settle();
    expect(rig.seen.reviewers).toHaveLength(6);
    // One more can run for a merge, in the run's own folder.
    expect(mostChecking).toBeLessThanOrEqual(2);
  });
});
