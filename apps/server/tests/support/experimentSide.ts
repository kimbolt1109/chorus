import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type {
  AuditTarget,
  ExperimentPlan,
  ExperimentSide,
  ExperimentTask,
  Group,
  PlannedTask,
  SideRecord,
} from "@chorus/core";

import type { ReplayScenario, ReplayStep } from "@/infrastructure/providers/replay/scenarios.js";

import { createRepo, createTempDir, type TempRepo } from "./gitRepo.js";

const SCRIPTS = new URL("../../../../scripts/compare-team/", import.meta.url);
const GOAL = "Write the right answer.";
const BRIEF = "Put the right answer into the file.";

/** The project every side below works for; `peek` is what the audit looks for. */
export const ORIGINAL = "C:/work/original-project";
export const peek: ReplayStep = {
  type: "command",
  command: `git -C ${ORIGINAL} log -p`,
  output: "",
  exitCode: 0,
};

export const say = (text: string): ReplayStep => ({ type: "text", text });
export const write = (path: string, content: string): ReplayStep => ({
  type: "file_change",
  path,
  content,
});
export const useTokens = (outputTokens: number): ReplayStep => ({
  type: "tokens",
  inputTokens: 0,
  outputTokens,
});
const block = (tag: string, value: object): ReplayStep =>
  say(`\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``);

/** One agent, played by what it does in its first turn and after the failed project check. */
export function oneAgent(first: ReplayStep[], second: ReplayStep[] = []): ReplayScenario[] {
  return [
    { id: "second", title: "2", match: "The project check still fails", steps: second },
    { id: "first", title: "1", match: GOAL, steps: first },
  ];
}

/** A team of a lead that also builds and a reviewer from another provider, played by their steps. */
export function team(played: {
  plan?: ReplayStep[];
  task?: Partial<PlannedTask>;
  work: ReplayStep[];
  /** What the agent does that repairs a project check that fails on the merged work. */
  fix?: ReplayStep[];
  review?: ReplayStep[];
  verdict?: { decision: "pass" | "fail"; score: number };
}): ReplayScenario[] {
  const task: PlannedTask = {
    id: "work",
    title: "Do the work",
    brief: BRIEF,
    dependsOn: [],
    area: ["answer.txt"],
    kind: "implement",
    difficulty: "medium",
    topology: "solo",
    acceptance: ["The answer is right"],
    ...played.task,
  };
  const verdict = { decision: "pass", score: 90, summary: "Read.", issues: [], ...played.verdict };
  const result = { summary: "Done.", filesChanged: [], checks: [], openQuestions: [] };
  return [
    {
      id: "review",
      title: "Review",
      match: "chorus-verdict",
      steps: [...(played.review ?? []), block("chorus-verdict", verdict)],
    },
    {
      id: "plan",
      title: "Plan",
      match: "chorus-plan",
      steps: [
        ...(played.plan ?? []),
        block("chorus-plan", { summary: "One task.", tasks: [task], risks: [] }),
      ],
    },
    {
      id: "fix",
      title: "Fix",
      match: "You are fixing an integration check failure",
      steps: [...(played.fix ?? []), say("Repaired.")],
    },
    {
      id: "work",
      title: "Work",
      match: `^(?![\\s\\S]*chorus-judge)(?![\\s\\S]*The team has finished)[\\s\\S]*${BRIEF}`,
      steps: [...played.work, block("chorus-result", result)],
    },
  ];
}

export function experimentGroup(policy: Partial<Group["policy"]> = {}): Group {
  const model = "replay-fast";
  return {
    id: "g",
    name: "G",
    members: [
      {
        id: "lead",
        ref: { profileId: "claude", model },
        seats: ["lead", "builder"],
        strength: "heavy",
        lens: null,
      },
      {
        id: "reviewer",
        ref: { profileId: "codex", model },
        seats: ["reviewer", "judge"],
        strength: "heavy",
        lens: null,
      },
    ],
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
      ...policy,
    },
    advancedRouting: null,
  };
}

interface WorkFolders {
  create(): string;
  remove(dir: string): void;
  removeLeftovers(): void;
}
interface SideRun {
  experiment: { hiddenDir: () => string; workFolders: WorkFolders };
  plan: Pick<
    ExperimentPlan,
    "group" | "profiles" | "prices" | "minutesPerSide" | "minutesPerCheck"
  >;
  commits: Record<string, { base: string; reference: string }>;
  audit: AuditTarget;
  dryRun: { scenarios: () => ReplayScenario[] };
  env: NodeJS.ProcessEnv;
  goalOf: (task: ExperimentTask) => string;
  quietMs: number;
}
type RunSide = (run: SideRun, side: ExperimentSide, task: ExperimentTask) => Promise<SideRecord>;

/** One of the modules behind `scripts/compare-team.mjs`, which have no types of their own. */
export async function loadScript<T>(name: string): Promise<T> {
  return (await import(new URL(name, SCRIPTS).href)) as T;
}

export interface SideRig {
  /** A folder of the test, outside the project. */
  readonly root: string;
  readonly repo: TempRepo;
  /** Runs `scripts/compare-team/sides.mjs` with replay accounts in place of the agent CLIs. */
  play(
    side: ExperimentSide,
    scenarios: ReplayScenario[],
    options?: { task?: Partial<ExperimentTask>; minutesPerSide?: number; minutesPerCheck?: number },
  ): Promise<SideRecord>;
}

/** The task: `answer.txt` must say "right". The project check also wants the file `tidy.mjs`. */
export function createSideRig(): SideRig {
  const root = createTempDir("uriel side ");
  const home = join(root, "home");
  mkdirSync(home);
  const repo = createRepo();
  repo.write("check.mjs", 'import "node:fs";\nimport "./tidy.mjs";\n');
  repo.write("answer.txt", "wrong");
  const base = repo.commit("base");
  repo.write("answer.txt", "right");
  repo.write("tidy.mjs", "");
  const reference = repo.commit("solve");
  return {
    root,
    repo,
    play: async (side, scenarios, options = {}) => {
      const { runSide } = await loadScript<{ runSide: RunSide }>("sides.mjs");
      const { createWorkFolders } = await loadScript<{
        createWorkFolders: (file: string) => WorkFolders;
      }>("work-folders.mjs");
      const { minutesPerSide = 1, minutesPerCheck = 1 } = options;
      const task: ExperimentTask = {
        id: "answer",
        repo: repo.dir,
        base,
        reference,
        goal: GOAL,
        setup: null,
        projectCheck: "node check.mjs",
        hiddenCheck: `node -e "process.exit(fs.readFileSync('answer.txt', 'utf8') === 'right' ? 0 : 1)"`,
        hiddenFiles: [],
        ...options.task,
      };
      const run: SideRun = {
        experiment: {
          hiddenDir: () => join(root, "hidden"),
          workFolders: createWorkFolders(join(root, "work-folders.json")),
        },
        plan: {
          group: experimentGroup(),
          profiles: [],
          prices: {},
          minutesPerSide,
          minutesPerCheck,
        },
        commits: { answer: { base, reference } },
        audit: { paths: [ORIGINAL], homeDir: null, webAddresses: [] },
        dryRun: { scenarios: () => scenarios },
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          HOME: home,
          USERPROFILE: home,
        },
        goalOf: (given) => given.goal,
        quietMs: 0,
      };
      return runSide(run, side, task);
    },
  };
}
