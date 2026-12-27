import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSideRig,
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

describe("a team", () => {
  it("delivers what its agents merged", async () => {
    const solved = await rig.play("team", team({ work: SOLVE }));
    expect(solved).toMatchObject({ ended: "delivered", outsideError: null, solved: true });
    expect(solved.audit).toEqual([]);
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
