import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ExperimentReport, Group, ProviderProfile } from "@chorus/core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRepo,
  createTempDir,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { loadScript } from "@tests/support/experimentSide.js";
import { requireServerBuild } from "@tests/support/serverBuild.js";

const SCRIPT = fileURLToPath(new URL("../../../../../scripts/compare-team.mjs", import.meta.url));
const TASKS = ["add", "subtract", "double"];

interface Evidence {
  folder: string;
  commits: number;
  remotes: string;
  hasHiddenFile: boolean;
  env: string;
}

/** A team run is a hundred git calls, which a busy PC makes slow. */
vi.setConfig({ testTimeout: 400_000, hookTimeout: 60_000 });

/** Notes what an agent could see in the folder it works in, and in the one that is graded. */
const PROBE = (evidence: string): string => `
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
appendFileSync(${JSON.stringify(evidence)}, JSON.stringify({
  folder: process.cwd(),
  commits: git("rev-list", "--all").split("\\n").length,
  remotes: git("remote"),
  hasHiddenFile: existsSync("hidden-add.mjs"),
  env: Object.values(process.env).join("\\n"),
}) + "\\n");
`;

const GROUP: Group = {
  id: "daily",
  name: "Daily team",
  members: [
    {
      id: "lead",
      ref: { profileId: "claude", model: "opus" },
      seats: ["lead", "builder"],
      strength: "heavy",
      lens: null,
    },
    {
      id: "reviewer",
      ref: { profileId: "codex", model: "gpt-6.2-sol" },
      seats: ["reviewer", "judge"],
      strength: "heavy",
      lens: null,
    },
  ],
  policy: {
    maxParallel: 1,
    reviewersPerTask: 1,
    maxReviewRounds: 2,
    passScore: 80,
    usageCutoffPercent: 85,
    requirePlanApproval: true,
    requireFinalApproval: true,
    reviewIsolation: "allow_isolated",
    budget: { maxAgentTurns: null, maxMinutes: null },
  },
  advancedRouting: null,
};

let root: string;
let folder: string;
let repo: TempRepo;
let base: string;
let reference: string;

beforeAll(requireServerBuild);

beforeEach(() => {
  root = createTempDir("uriel compare ");
  folder = join(root, "experiment");
  for (const name of ["experiment", "home", "temp"]) mkdirSync(join(root, name));
  repo = createRepo();
  for (const task of TASKS) repo.write(`src/${task}.mjs`, "export default () => 0;\n");
  repo.write("probe.mjs", PROBE(evidenceFile()));
  repo.write("check.mjs", 'import { statSync } from "node:fs";\nstatSync("installed");\n');
  base = repo.commit("base");
  repo.write("src/add.mjs", "export default (a, b) => a + b;\n");
  repo.write("src/subtract.mjs", "export default (a, b) => a - b;\n");
  repo.write("src/double.mjs", "export default (a) => a + a;\n");
  for (const [task, wanted] of [
    ["add", 6],
    ["subtract", 2],
    ["double", 8],
  ] as const) {
    repo.write(
      `hidden-${task}.mjs`,
      `import run from "./src/${task}.mjs";\nprocess.exit(run(4, 2) === ${wanted} ? 0 : 1);\n`,
    );
  }
  reference = repo.commit("solve all");
});

afterEach(() => {
  removeTempDirs();
});

function writePlan(overrides: object = {}, taskOverrides: object = {}, ids = ["add"]): void {
  const tasks = ids.map((id) => ({
    id,
    repo: repo.dir,
    base,
    reference,
    goal: `Make src/${id}.mjs do what its name says.`,
    projectCheck: `node --check src/${id}.mjs`,
    hiddenCheck: `node hidden-${id}.mjs`,
    hiddenFiles: [`hidden-${id}.mjs`],
    ...taskOverrides,
  }));
  const plan = {
    version: 1,
    name: "daily",
    seed: "s",
    group: GROUP,
    passes: 1,
    tasks,
    ...overrides,
  };
  writeFileSync(join(folder, "plan.json"), JSON.stringify(plan));
}

/**
 * Two replay accounts take the way of a real run, without a scenario of the dry run or an agent CLI.
 * A team never takes a replay account as its reviewer, so its task ends up with the owner.
 */
function writeReplayPlan(usageCutoffPercent = 85): void {
  const profileIds = ["replay", "second"];
  const members = GROUP.members.map((member, index) => ({
    ...member,
    ref: { profileId: profileIds[index] ?? "", model: "replay-fast" },
  }));
  const second: ProviderProfile = {
    id: "second",
    kind: "replay",
    label: "Second",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  };
  const policy = { ...GROUP.policy, usageCutoffPercent };
  writePlan({ group: { ...GROUP, members, policy }, profiles: [second], passes: 4 });
}

/** Everything the script starts gets an empty home and a temporary folder of this test. */
function compare(...args: string[]) {
  const home = join(root, "home");
  const temp = join(root, "temp");
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    OLDPWD: repo.dir,
    OPENAI_API_KEY: "sk-not-a-real-key",
  };
  return new Promise<{ status: number; output: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [SCRIPT, ...args],
      { env, windowsHide: true },
      (error, stdout, stderr) => {
        const status = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
        resolve({ status, output: `${stdout}\n${stderr}` });
      },
    );
    child.stdin?.end();
  });
}

const evidenceFile = () => join(root, "evidence.jsonl");
const logFile = () => join(folder, "results.jsonl");

const readReport = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as ExperimentReport;

describe("comparing a team with one agent", () => {
  it("goes from the plan to the report in a dry run, without a model and without a trace", async () => {
    writePlan({}, {}, TASKS);
    const refs = repo.git("for-each-ref");
    expect((await compare("prepare", folder)).status).toBe(0);

    const run = await compare("run", folder, "--dry-run", "--one", "0", "--team", "1");
    expect(run.output).toContain("DRY RUN");
    expect(run.status).toBe(0);

    const report = readReport(join(folder, "dry-run"));
    expect(report.counts).toEqual({ both: 0, onlyTeam: 3, onlyOne: 0, neither: 0 });
    expect(report.endings).toEqual({ team: { delivered: 3 }, one: { delivered: 3 } });
    // The lead, the workers and the reviewer of a team all count.
    expect(report.usage.one.outputTokens).toBe(3 * 200);
    expect(report.usage.team.outputTokens).toBeGreaterThan(2 * report.usage.one.outputTokens);
    expect(existsSync(logFile())).toBe(false);

    expect(repo.git("for-each-ref")).toBe(refs);
    expect(repo.git("status", "--porcelain")).toBe("");
    expect(repo.git("worktree", "list").split("\n")).toHaveLength(1);
    expect(readdirSync(join(root, "home"))).toEqual([]);
    expect(readdirSync(join(root, "temp"))).toEqual([]);
  });

  it("gives neither side the later commits, the hidden files or a hint where they are", async () => {
    writePlan({}, { setup: "node probe.mjs" });
    expect((await compare("prepare", folder)).status).toBe(0);
    writeFileSync(evidenceFile(), "");
    expect((await compare("run", folder, "--dry-run", "--limit", "1")).status).toBe(0);

    const seen = readFileSync(evidenceFile(), "utf8").trim().split("\n");
    // Each side works in one folder and is graded in another, which alone has the hidden files.
    const [first, firstGraded, second, secondGraded, ...rest] = seen.map(
      (line) => JSON.parse(line) as Evidence,
    );
    expect(rest).toEqual([]);
    for (const graded of [firstGraded, secondGraded]) expect(graded?.hasHiddenFile).toBe(true);
    for (const side of [first, second]) {
      expect(side).toMatchObject({ commits: 1, remotes: "", hasHiddenFile: false });
      for (const secret of [folder, repo.dir, "sk-not-a-real-key"]) {
        expect(side?.env.toLowerCase()).not.toContain(secret.toLowerCase());
      }
      expect(side?.folder).not.toMatch(/experiment|compare-team|add|subtract|double/i);
    }
    expect(new Set([first, firstGraded, second, secondGraded].map((at) => at?.folder)).size).toBe(
      4,
    );
  });

  it("refuses a task whose hidden check cannot tell solved from unsolved", async () => {
    writePlan({}, { hiddenCheck: "node --version" });
    const { status, output } = await compare("prepare", folder);
    expect(status).toBe(1);
    expect(output).toContain("add: its hidden check already passes on the base commit");
    expect(existsSync(join(folder, "lock.json"))).toBe(false);

    writePlan({}, { hiddenCheck: "node hidden-missing.mjs" });
    expect((await compare("prepare", folder)).output).toContain(
      "add: on the reference commit: The hidden check failed",
    );
  });

  it("refuses a project check that needs the setup, which a team's worktrees do not have", async () => {
    writePlan(
      {},
      { setup: "node -e \"fs.writeFileSync('installed', '')\"", projectCheck: "node check.mjs" },
    );
    const { status, output } = await compare("prepare", folder);
    expect(status).toBe(1);
    expect(output).toContain("add: on a fresh checkout of the reference commit");
    expect(output).toContain("must install what it needs");
  });

  it("refuses a project that cannot be copied whole", async () => {
    repo.git("update-index", "--add", "--cacheinfo", `160000,${base},vendor`);
    repo.git("commit", "--quiet", "--message", "add a submodule");
    reference = repo.git("rev-parse", "HEAD");
    writePlan();
    expect((await compare("prepare", folder)).output).toContain(
      "add: the project cannot be copied: it has submodules.",
    );

    repo.git("rm", "--quiet", "--cached", "vendor");
    repo.write("assets/.gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n");
    reference = repo.commit("keep the pictures in LFS");
    writePlan();
    expect((await compare("prepare", folder)).output).toContain(
      "add: the project cannot be copied: it keeps files in Git LFS.",
    );
    expect(existsSync(join(folder, "lock.json"))).toBe(false);
  });

  it("refuses to run when one of the owner's hidden files has changed since", async () => {
    const own = join(folder, "hidden", "add", "own.mjs");
    mkdirSync(join(folder, "hidden", "add"), { recursive: true });
    writeFileSync(own, "");
    writePlan();
    expect((await compare("prepare", folder)).status).toBe(0);
    writeFileSync(own, "process.exit(0);");
    const { status, output } = await compare("run", folder, "--dry-run");
    expect(status).toBe(1);
    expect(output).toContain("The plan or a hidden file has changed since `prepare`");
  });

  it("lets nothing but the report happen while the experiment runs in another window", async () => {
    writePlan();
    expect((await compare("prepare", folder)).status).toBe(0);
    const { openExperiment } = await loadScript<{
      openExperiment: (dir: string) => object;
    }>("experiment-folder.mjs");
    const { holdExperiment } = await loadScript<{
      holdExperiment: (experiment: object) => Promise<() => void>;
    }>("hold.mjs");
    const release = await holdExperiment(openExperiment(folder));
    try {
      for (const args of [["prepare"], ["run", "--dry-run"], ["run", "--yes"]] as const) {
        const [command, ...options] = args;
        const { status, output } = await compare(command, folder, ...options);
        expect(status).toBe(1);
        expect(output).toContain("already running in another window");
      }
      expect((await compare("report", folder)).output).toContain("No answer yet: 0 of at most 1");
    } finally {
      release();
    }
  });

  it("says that there has been no dry run instead of reporting on one", async () => {
    writePlan();
    const { status, output } = await compare("report", folder, "--dry-run");
    expect(status).toBe(1);
    expect(output.trim()).toBe("error: This experiment has had no dry run yet.");
  });

  it("does not keep a small plan going after its end", async () => {
    writePlan();
    const { status, output } = await compare("run", folder, "--dry-run", "--keep-going");
    expect(status).toBe(1);
    expect(output).toContain("--keep-going needs a plan of more than 60 pairs.");
  });

  it("starts no agent before the owner agrees to what a run costs", async () => {
    writePlan({ passes: 4 });
    expect((await compare("run", folder)).output).toContain("not prepared yet");
    await compare("prepare", folder);
    const { status, output } = await compare("run", folder);
    expect(status).toBe(1);
    expect(output).toContain("At most 4 pairs: 4 runs of one agent and 4 team runs");
    expect(output).toContain("your own quota");
    expect(output).toContain("Nothing was started. Add --yes");
    expect(existsSync(logFile())).toBe(false);
  });

  it("goes on where it stopped, and refuses a plan that was changed after the first pair", async () => {
    writeReplayPlan();
    await compare("prepare", folder);
    expect((await compare("run", folder, "--yes", "--limit", "1")).status).toBe(0);
    const report = readReport(folder);
    expect(report.dryRun).toBe(false);
    expect(report.counts).toEqual({ both: 0, onlyTeam: 0, onlyOne: 0, neither: 1 });
    expect(report.endings).toEqual({ team: { escalated: 1 }, one: { delivered: 1 } });

    const plan = readFileSync(join(folder, "plan.json"), "utf8");
    writeFileSync(join(folder, "plan.json"), plan.replace("what its name says", "its best"));
    const changed = await compare("run", folder, "--yes");
    expect(changed.status).toBe(1);
    expect(changed.output).toContain("has changed since the first run");
    expect((await compare("prepare", folder)).output).toContain("has already run");

    writeFileSync(join(folder, "plan.json"), plan);
    const next = await compare("run", folder, "--yes", "--limit", "1");
    expect(next.output).toContain("At most 3 more pairs");
    expect(next.output).toContain("Pair 2 of at most 4");
    expect(readReport(folder).finishedPairs).toBe(2);
  });

  it("starts no pair while a quota window is at the group's cutoff", async () => {
    writeReplayPlan(20);
    await compare("prepare", folder);
    const { status, output } = await compare("run", folder, "--yes");
    expect(status).toBe(0);
    expect(output).toMatch(/Stopped to keep some of your quota: .*: 30% of its .* is used/);
    expect(existsSync(logFile())).toBe(false);
  });

  it("refuses to keep an experiment inside a project", async () => {
    folder = join(repo.dir, "experiment");
    mkdirSync(folder);
    writePlan();
    const { status, output } = await compare("prepare", folder);
    expect(status).toBe(1);
    expect(output).toContain("Keep the experiment outside every project");
  });
});
