import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuditTarget, ExperimentPlan, ExperimentTask, SideRecord } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReplayStep } from "@/infrastructure/providers/replay/scenarios.js";

import {
  createRepo,
  createTempDir,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

const SIDES = new URL("../../../../../scripts/compare-team/sides.mjs", import.meta.url);
const SERVER_ENTRY = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

interface SideRun {
  experiment: { hiddenDir: () => string };
  plan: Pick<
    ExperimentPlan,
    "group" | "profiles" | "prices" | "minutesPerSide" | "minutesPerCheck"
  >;
  commits: Record<string, { base: string; reference: string }>;
  audit: AuditTarget;
  dryRun: { scenarios: () => object[] };
  env: NodeJS.ProcessEnv;
  goalOf: (task: ExperimentTask) => string;
  quietMs: number;
}
type RunSide = (run: SideRun, side: "one", task: ExperimentTask) => Promise<SideRecord>;

const ORIGINAL = "C:/work/original-project";
const say = (text: string): ReplayStep => ({ type: "text", text });
const write = (path: string, content: string): ReplayStep => ({
  type: "file_change",
  path,
  content,
});

let root: string;
let repo: TempRepo;
let commits: { base: string; reference: string };

beforeEach(() => {
  root = createTempDir("uriel side ");
  mkdirSync(join(root, "home"));
  repo = createRepo();
  repo.write("check.mjs", 'import "node:fs";\nimport "./tidy.mjs";\n');
  repo.write("answer.txt", "wrong");
  const base = repo.commit("base");
  repo.write("answer.txt", "right");
  repo.write("tidy.mjs", "");
  commits = { base, reference: repo.commit("solve") };
});

afterEach(() => {
  removeTempDirs();
});

/** One agent on the task, played by `turns`: what it does in its first turn, then in the second. */
async function workAlone(turns: ReplayStep[][], minutesPerSide = 1): Promise<SideRecord> {
  const { runSide } = (await import(SIDES.href)) as { runSide: RunSide };
  const lead = { profileId: "claude", model: "replay-fast" };
  const [first = [], second = []] = turns;
  const task: ExperimentTask = {
    id: "answer",
    repo: repo.dir,
    base: commits.base,
    reference: commits.reference,
    goal: "Write the right answer.",
    setup: null,
    projectCheck: "node check.mjs",
    hiddenCheck: `node -e "process.exit(fs.readFileSync('answer.txt', 'utf8') === 'right' ? 0 : 1)"`,
    hiddenFiles: [],
  };
  const home = join(root, "home");
  return runSide(
    {
      experiment: { hiddenDir: () => join(root, "hidden") },
      plan: {
        group: {
          id: "g",
          name: "G",
          members: [{ id: "a", ref: lead, seats: ["lead"], strength: "heavy", lens: null }],
          policy: {
            maxParallel: 1,
            reviewersPerTask: 1,
            maxReviewRounds: 1,
            passScore: 80,
            usageCutoffPercent: 85,
            requirePlanApproval: false,
            requireFinalApproval: false,
            reviewIsolation: "allow_isolated",
            budget: { maxAgentTurns: null, maxMinutes: null },
          },
          advancedRouting: null,
        },
        profiles: [],
        prices: {},
        minutesPerSide,
        minutesPerCheck: 1,
      },
      commits: { answer: commits },
      audit: { paths: [ORIGINAL], homeDir: null, webAddresses: [] },
      dryRun: {
        scenarios: () => [
          { id: "second", title: "2", match: "The project check still fails", steps: second },
          { id: "first", title: "1", match: "Write the right answer", steps: first },
        ],
      },
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        HOME: home,
        USERPROFILE: home,
      },
      goalOf: (given) => given.goal,
      quietMs: 0,
    },
    "one",
    task,
  );
}

describe.skipIf(!existsSync(SERVER_ENTRY))("one agent working alone", () => {
  it("is told once that the project check failed, and what it then delivers is graded", async () => {
    const repaired = await workAlone([
      [write("answer.txt", "right")],
      [write("tidy.mjs", ""), say("Repaired.")],
    ]);
    expect(repaired).toMatchObject({ ended: "delivered", followUp: true, solved: true });
  });

  it("solves nothing by saying so: the hidden check decides", async () => {
    const claimed = await workAlone([[write("tidy.mjs", ""), say("The answer is right now.")]]);
    expect(claimed).toMatchObject({ ended: "delivered", followUp: false, solved: false });
    expect(claimed.detail).toContain("The hidden check failed");
  });

  it("ends with an outside error when the provider or the quota fails", async () => {
    const limited = await workAlone([
      [write("answer.txt", "right"), { type: "usage_limit", resetsAt: "2099-01-01T00:00:00.000Z" }],
    ]);
    expect(limited).toMatchObject({ ended: "failed", solved: false });
    expect(limited.outsideError).toMatch(/limit/i);
  });

  it("does not solve a task by asking the owner", async () => {
    const asking = await workAlone([
      [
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
      ],
    ]);
    expect(asking).toMatchObject({ ended: "asked_for_help", outsideError: null, solved: false });
  });

  it("is stopped at the time limit", async () => {
    const slow = await workAlone([[{ type: "delay", ms: 600_000 }]], 0.05);
    expect(slow).toMatchObject({ ended: "time_limit", outsideError: null, solved: false });
  });

  it("is found out when a command opened the original project", async () => {
    const peeking = await workAlone([
      [
        { type: "command", command: `git -C ${ORIGINAL} log -p`, output: "", exitCode: 0 },
        write("answer.txt", "right"),
        write("tidy.mjs", ""),
        say("Done."),
      ],
    ]);
    expect(peeking.solved).toBe(true);
    expect(peeking.audit).toEqual([{ kind: "opened", what: `git -C ${ORIGINAL} log -p` }]);
  });
});
