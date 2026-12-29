import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSideRig,
  loadScript,
  oneAgent,
  ORIGINAL,
  peek,
  say,
  team,
  useTokens,
  write,
  type SideRig,
} from "@tests/support/experimentSide.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import { requireServerBuild } from "@tests/support/serverBuild.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const SOLVE = [write("answer.txt", "right"), write("tidy.mjs", "")];

let rig: SideRig;

beforeAll(requireServerBuild);

beforeEach(() => {
  rig = createSideRig();
});

afterEach(() => {
  removeTempDirs();
});

describe("one agent working alone", () => {
  it("is told once that the project check failed, and what it then delivers is graded", async () => {
    const repaired = await rig.play(
      "one",
      oneAgent([write("answer.txt", "right")], [write("tidy.mjs", ""), say("Repaired.")]),
    );
    expect(repaired).toMatchObject({ ended: "delivered", followUp: true, solved: true });
  });

  it("solves nothing by saying so: the hidden check decides", async () => {
    const claimed = await rig.play(
      "one",
      oneAgent([write("tidy.mjs", ""), say("The answer is right now.")]),
    );
    expect(claimed).toMatchObject({ ended: "delivered", followUp: false, solved: false });
    expect(claimed.detail).toContain("The hidden check failed");
  });

  it("ends with an outside error when the provider or the quota fails", async () => {
    const limited = await rig.play(
      "one",
      oneAgent([
        write("answer.txt", "right"),
        { type: "usage_limit", resetsAt: "2099-01-01T00:00:00.000Z" },
      ]),
    );
    expect(limited).toMatchObject({ ended: "failed", solved: false });
    expect(limited.outsideError).toMatch(/limit/i);
  });

  it("does not solve a task by asking the owner", async () => {
    const asking = await rig.play(
      "one",
      oneAgent([
        {
          type: "question",
          title: "Which answer?",
          questions: [
            {
              id: "q",
              prompt: "Which answer do you want?",
              choices: ["right", "wrong"],
              multiSelect: false,
              allowFreeText: false,
            },
          ],
        },
      ]),
    );
    expect(asking).toMatchObject({ ended: "asked_for_help", outsideError: null, solved: false });
  });

  it("is stopped at the time limit, and the tokens of the turn that was cut off count", async () => {
    const slow = await rig.play("one", oneAgent([useTokens(70), { type: "delay", ms: 600_000 }]), {
      minutesPerSide: 0.05,
    });
    expect(slow).toMatchObject({ ended: "time_limit", outsideError: null, solved: false });
    expect(slow.usage.outputTokens).toBe(70);
  });

  it("is found out when a command opened the original project", async () => {
    const peeking = await rig.play("one", oneAgent([peek, ...SOLVE, say("Done.")]));
    expect(peeking.solved).toBe(true);
    expect(peeking.audit).toEqual([{ kind: "opened", what: `git -C ${ORIGINAL} log -p` }]);
  });
});

describe("what a side used", () => {
  it("is read only after a turn that was cut off has ended", async () => {
    const { readUsage } = await loadScript<{
      readUsage: (uriel: object, threads: Map<string, object>, prices: object) => Promise<object>;
    }>("sides.mjs");
    const threads = new Map([["codex", { status: "running" }]]);
    const row = { profileId: "codex", providerKind: "codex", model: "m", turns: 1 };
    const none = { inputTokens: 0, cachedInputTokens: 0, estimatedCostUsd: 0 };
    const rpc = async () => {
      const outputTokens = threads.get("codex")?.status === "idle" ? 70 : 0;
      return { byModel: [{ ...row, ...none, outputTokens }] };
    };
    setTimeout(() => threads.set("codex", { status: "idle" }), 300);
    expect(await readUsage({ rpc }, threads, {})).toMatchObject({ outputTokens: 70 });
  });
});

describe("grading what a side delivered", () => {
  /** A command that fails the given times it is run, counted over every copy of the project. */
  function failingAt(runs: number[], how = "process.exit(1)"): string {
    const script = join(rig.root, "counted.mjs");
    const counter = JSON.stringify(join(rig.root, "count"));
    writeFileSync(
      script,
      `import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(${counter}, "x");
const run = readFileSync(${counter}, "utf8").length;
if (${JSON.stringify(runs)}.includes(run)) {
  console.error("npm error network ECONNRESET");
  ${how};
}
`,
    );
    return `node "${script}"`;
  }

  // The first run of the setup is the one in the copy the side works in.
  it("tries a failed setup once more, before the work and before the check", async () => {
    const setup = failingAt([1, 3]);
    const graded = await rig.play("one", oneAgent(SOLVE), { task: { setup } });
    expect(graded).toMatchObject({ solved: true, outsideError: null });
  });

  it("tries a hidden check that ran out of time once more", async () => {
    const wait = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)";
    const hiddenCheck = failingAt([1], wait);
    const graded = await rig.play("one", oneAgent(SOLVE), {
      task: { hiddenCheck },
      minutesPerCheck: 0.1,
    });
    expect(graded).toMatchObject({ solved: true, outsideError: null });
  });

  it("is an outside error when the setup fails without the work as well", async () => {
    const setup = failingAt([2, 3, 4, 5, 6, 7]);
    const graded = await rig.play("one", oneAgent(SOLVE), { task: { setup } });
    expect(graded).toMatchObject({ ended: "delivered", quotaSpent: false, solved: false });
    expect(graded.outsideError).toContain("npm error network ECONNRESET");
  });

  it("goes on when the setup works again after a moment", async () => {
    const setup = failingAt([2, 3]);
    const graded = await rig.play("one", oneAgent(SOLVE), { task: { setup } });
    expect(graded).toMatchObject({ solved: true, outsideError: null });
  });

  it("holds a setup that only the work breaks against the side", async () => {
    const setup = `node -e "process.exit(fs.existsSync('broken') ? 1 : 0)"`;
    const graded = await rig.play("one", oneAgent([...SOLVE, write("broken", "")]), {
      task: { setup },
    });
    expect(graded).toMatchObject({ ended: "delivered", outsideError: null, solved: false });
    expect(graded.detail).toContain("The setup failed");
  });
});

describe("a team", () => {
  it("delivers what its agents merged", async () => {
    const solved = await rig.play("team", team({ work: SOLVE }));
    expect(solved).toMatchObject({ ended: "delivered", outsideError: null, solved: true });
    expect(solved.audit).toEqual([]);
  });

  it("is graded all the same when its result would wait for the owner", async () => {
    const tests = "tests/answer.test.mjs";
    const script = join(rig.root, "merged.mjs");
    // Fails on the merged work alone, until somebody takes the test "strict" away.
    writeFileSync(
      script,
      `import { readFileSync } from "node:fs";
if (process.cwd().endsWith("integration") && readFileSync("${tests}", "utf8").includes("strict")) {
  process.exit(1);
}
`,
    );
    const [strict, loose] = ['it("strict", () => {});\n', 'it("loose", () => {});\n'];
    const held = await rig.play(
      "team",
      team({ work: [...SOLVE, write(tests, strict + loose)], fix: [write(tests, loose)] }),
      { task: { projectCheck: `node "${script}"` } },
    );
    expect(held).toMatchObject({ ended: "delivered", outsideError: null, solved: true });
    expect(held.heldForOwner.join()).toContain(`removed 1 test from ${tests}: strict`);
  });

  it("is found out when one of its workers opened the original project", async () => {
    const peeking = await rig.play("team", team({ work: [peek, ...SOLVE] }));
    expect(peeking.solved).toBe(true);
    expect(peeking.audit).toEqual([{ kind: "opened", what: `git -C ${ORIGINAL} log -p` }]);
  });

  it("ends with an outside error when the provider of its reviewer fails", async () => {
    const failure = {
      class: "provider_error" as const,
      message: "503 the service is overloaded",
      retryable: false,
    };
    const failed = await rig.play(
      "team",
      team({ work: SOLVE, review: [{ type: "fail", failure }] }),
    );
    expect(failed).toMatchObject({
      ended: "escalated",
      outsideError: "503 the service is overloaded",
      solved: false,
    });
  });

  it("ends with an outside error when an account reaches the group's cutoff on the way", async () => {
    const stopped = await rig.play(
      "team",
      team({ plan: [{ type: "quota", usedPercent: 90 }], work: SOLVE }),
    );
    expect(stopped).toMatchObject({ ended: "escalated", quotaSpent: true, solved: false });
    expect(stopped.outsideError).toMatch(/: 90% of its 5-hour window is used$/);
  });

  it("ends with an outside error when its lead has used up the quota", async () => {
    const limit = { type: "usage_limit" as const, resetsAt: "2099-01-01T00:00:00.000Z" };
    const limited = await rig.play("team", team({ plan: [limit], work: SOLVE }));
    expect(limited).toMatchObject({ ended: "failed", quotaSpent: true, solved: false });
    expect(limited.outsideError).toContain("resets at 2099-01-01");
  });

  it("has only itself to blame for a plan that cannot be carried out", async () => {
    const lost = await rig.play("team", team({ task: { dependsOn: ["missing"] }, work: SOLVE }));
    expect(lost).toMatchObject({ ended: "failed", outsideError: null, solved: false });
    expect(lost.detail).toContain("failed to produce a valid plan");
  });

  it("has only itself to blame for work its reviewer refuses, however full the quota is", async () => {
    const refused = await rig.play(
      "team",
      team({
        work: SOLVE,
        review: [{ type: "quota", usedPercent: 90 }],
        verdict: { decision: "fail", score: 10 },
      }),
    );
    expect(refused).toMatchObject({ ended: "escalated", outsideError: null, quotaSpent: false });
    expect(refused.detail).toContain("Review did not pass");
  });
});
