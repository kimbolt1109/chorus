import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExperimentReport, ExperimentSide, ProviderEntry, SideRecord } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { experimentGroup } from "@tests/support/experimentSide.js";
import {
  createRepo,
  createTempDir,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

const SCRIPTS = new URL("../../../../../scripts/compare-team/", import.meta.url);

interface Work {
  checkAccounts: () => Promise<string | null>;
  runSide: (run: object, side: ExperimentSide) => Promise<SideRecord>;
}
interface Uriel {
  rpc: (method: string, params: { profileId: string }) => Promise<ProviderEntry>;
}
type ReadQuotas = (
  uriel: Uriel,
  entries: ProviderEntry[],
  options: { pauseMs: number },
) => Promise<ProviderEntry[]>;
interface Experiment {
  logFile: string;
}

let folder: string;
let repo: TempRepo;
/** What each side does when it is its turn; the test changes it on the way. */
let play: Record<ExperimentSide, () => SideRecord>;
let started: ExperimentSide[];
let checkAccounts: Work["checkAccounts"];
let said: string[];

const side = (overrides: Partial<SideRecord> = {}): SideRecord => ({
  ended: "delivered",
  detail: null,
  outsideError: null,
  quotaSpent: false,
  solved: true,
  followUp: false,
  heldForOwner: [],
  audit: [],
  usage: {
    freshInputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 0,
    valueUsd: 0,
    unpricedModels: [],
  },
  minutes: 1,
  ...overrides,
});
beforeEach(() => {
  const root = createTempDir("uriel pairs ");
  folder = join(root, "experiment");
  for (const name of ["experiment", "temp"]) mkdirSync(join(root, name));
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, join(root, "temp"));
  repo = createRepo();
  play = { team: side, one: side };
  started = [];
  said = [];
  checkAccounts = async () => null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDirs();
});

function writePlan(tasks: number, passes: number): void {
  const plan = {
    version: 1,
    name: "pairs",
    seed: "s",
    group: experimentGroup(),
    passes,
    tasks: Array.from({ length: tasks }, (_, index) => ({
      id: `task-${index}`,
      repo: repo.dir,
      base: "main",
      reference: "main",
      goal: "Do it.",
      hiddenCheck: "node hidden.mjs",
    })),
  };
  writeFileSync(join(folder, "plan.json"), JSON.stringify(plan));
}

const load = (name: string) => import(new URL(name, SCRIPTS).href);

/** The run as `compare-team.mjs run` does it, with made-up sides. */
async function run(
  options: { keepGoing?: boolean; pauseMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const { openExperiment } = (await load("experiment-folder.mjs")) as {
    openExperiment: (folder: string) => Experiment;
  };
  const { runPairs } = (await load("run-pairs.mjs")) as {
    runPairs: (experiment: Experiment, commits: object, options: object) => Promise<string>;
  };
  const work: Work = {
    checkAccounts: () => checkAccounts(),
    runSide: async (_run, which) => {
      started.push(which);
      return play[which]();
    },
  };
  return runPairs(
    openExperiment(folder),
    {},
    {
      keepGoing: false,
      limit: Infinity,
      pauseMs: 0,
      say: (text: string) => said.push(text),
      work,
      ...options,
    },
  );
}

const report = () =>
  JSON.parse(readFileSync(join(folder, "report.json"), "utf8")) as ExperimentReport;

/** With this seed one agent goes first in the only pair of a plan with one task. */
describe("a pair that cannot be finished", () => {
  it("stops before the team when one agent has used the quota up to the cutoff", async () => {
    writePlan(1, 1);
    const readings = [null, "to keep some of your quota: claude: 86% is used"];
    checkAccounts = async () => readings.shift() ?? null;

    expect(await run()).toContain("Stopped to keep some of your quota: claude: 86% is used.");
    expect(started).toEqual(["one"]);
    expect(report()).toMatchObject({ finishedPairs: 0, interrupted: 1, voids: { team: [] } });
    expect(report().usage.stopped.freshInputTokens).toBe(100);

    expect(await run()).toBe("The experiment is decided.");
    expect(started).toEqual(["one", "one", "team"]);
    expect(report().counts).toEqual({ both: 1, onlyTeam: 0, onlyOne: 0, neither: 0 });
  });

  it("keeps what the first side used when the second one cannot even start", async () => {
    writePlan(1, 1);
    play.team = () => {
      throw new Error("the setup failed: npm error network");
    };
    await expect(run()).rejects.toThrow("the setup failed");
    expect(report()).toMatchObject({ finishedPairs: 0, interrupted: 1 });
    expect(report().usage.stopped.freshInputTokens).toBe(100);

    play.team = side;
    expect(await run()).toBe("The experiment is decided.");
    expect(report()).toMatchObject({ finishedPairs: 1, interrupted: 1 });
  });
});

describe("an error from outside", () => {
  const down = () => side({ ended: "failed", outsideError: "503 overloaded", solved: false });

  it("gets time to pass, and then the pair runs again and counts", async () => {
    writePlan(1, 1);
    play.team = () => {
      play.team = side;
      return down();
    };
    expect(await run()).toBe("The experiment is decided.");
    expect(started).toEqual(["one", "team", "one", "team"]);
    expect(said.join("\n")).toContain(
      "An outside error: 503 overloaded\nThe next try starts in 0 minutes.",
    );
    expect(report()).toMatchObject({ finishedPairs: 1, voids: { team: ["503 overloaded"] } });
    expect(report().counts.both).toBe(1);
  });

  it("stops the run when it comes back, so that a long outage never makes a verdict", async () => {
    writePlan(16, 4);
    play.team = down;
    expect(await run()).toBe(
      "Stopped after an outside error: 503 overloaded. Start it again when that is over. The next error of this kind counts as not solved for the side it hits.",
    );
    expect(report()).toMatchObject({ finishedPairs: 0, verdict: null });

    // The third error counts, as the brief wants it, but no other pair runs into the same outage.
    expect(await run()).toMatch(/^Stopped after an outside error/);
    expect(report()).toMatchObject({ finishedPairs: 1, verdict: null, counts: { onlyOne: 1 } });
  });

  it("stops the run at once when a quota is used up", async () => {
    writePlan(16, 4);
    play.team = () => side({ ended: "failed", outsideError: "limit until 3pm.", quotaSpent: true });
    expect(await run()).toBe(
      "Stopped after an outside error: limit until 3pm. Start it again when that is over.",
    );
    expect(report().voids.team).toHaveLength(1);
  });

  it("does not keep the owner waiting who stops the run", async () => {
    writePlan(1, 1);
    play.team = down;
    const stopper = new AbortController();
    const running = run({ pauseMs: 600_000, signal: stopper.signal });
    await vi.waitFor(() => expect(said.join("\n")).toContain("in 10 minutes"), 20_000);
    stopper.abort();
    await expect(running).rejects.toThrow();
  });
});

describe("the quota of the accounts", () => {
  const entry = (id: string, reportsQuota: boolean, used: number | null) =>
    ({
      profile: { id, label: id },
      capabilities: { reportsQuota },
      quota: used === null ? null : { windows: [{ usedPercent: used }] },
    }) as unknown as ProviderEntry;

  it("is asked for again when an account that reports it did not answer", async () => {
    const { readQuotas } = (await load("accounts.mjs")) as { readQuotas: ReadQuotas };
    const answers = [entry("claude", true, null), new Error("offline"), entry("claude", true, 40)];
    const asked: string[] = [];
    const uriel: Uriel = {
      rpc: async (method, { profileId }) => {
        asked.push(`${method} ${profileId}`);
        const answer = answers.shift();
        if (answer === undefined || answer instanceof Error) throw answer ?? new Error("offline");
        return answer;
      },
    };
    const silent = entry("qwen", false, null);
    const entries = [entry("claude", true, null), silent];
    expect(await readQuotas(uriel, entries, { pauseMs: 0 })).toEqual([
      entry("claude", true, 40),
      silent,
    ]);
    expect(asked).toEqual(Array(3).fill("providers.refreshQuota claude"));

    // Three tries without an answer leave it unknown; `unreadQuotas` stops the run then.
    expect(await readQuotas(uriel, entries, { pauseMs: 0 })).toEqual(entries);
    expect(asked).toHaveLength(6);
  });
});

describe("a plan of more than 60 pairs", () => {
  it("gives up when the team is not ahead, and goes on when the owner wants that", async () => {
    writePlan(16, 4);
    expect(await run()).toBe("The experiment is decided.");
    expect(report()).toMatchObject({ finishedPairs: 30, verdict: "team_not_ahead" });

    expect(await run({ keepGoing: true })).toBe("The experiment is decided.");
    expect(report()).toMatchObject({ finishedPairs: 64, verdict: "not_settled" });
  });
});
