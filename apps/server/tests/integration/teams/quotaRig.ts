import type {
  ModelRef,
  PlannedTask,
  ProviderEntry,
  RoutingTable,
  TeamOptions,
  TeamTask,
} from "@chorus/core";

import type { TeamService } from "@/domain/teams/teamService.js";
import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";

import { agents, ALPHA, PASS, result, WAIT_MS, write, type Reply } from "./retryRig.js";
import {
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TurnScript,
} from "./teamHarness.js";

const HOUR = 3_600_000;

export const CLAUDE: ModelRef = { profileId: "claude-main", model: "opus" };
export const CODEX: ModelRef = { profileId: "codex-main", model: "gpt-5" };
export const AGY: ModelRef = { profileId: "agy-main", model: "gemini-pro" };

/** The same workers for every difficulty. */
export function routedTo(workers: ModelRef[], over: Partial<RoutingTable> = {}): RoutingTable {
  const rows = { easy: workers, medium: workers, hard: workers, hardest: workers };
  return { ...rows, reviewers: [CODEX, AGY], judges: [AGY, CODEX], ...over };
}

export interface QuotaRun {
  plan?: Partial<PlannedTask>;
  options?: Partial<TeamOptions>;
  /** Percent used and hours to the reset of an account, before the run starts. */
  used?: Record<string, [number, number | null]>;
  worker?: (turn: RecordedTurn, limit: Limit) => Reply | Promise<Reply>;
  reviewer?: (turn: RecordedTurn, limit: Limit) => Reply | undefined;
  judge?: (turn: RecordedTurn, limit: Limit) => Reply;
}

/** The answer of an account that has no quota for so many hours, or nobody knows how long. */
type Limit = (hours: number | null) => TeamTurnOutcome;

/** A run of one task on accounts whose quota runs out, and a clock that the test moves. */
export async function startQuotaRun(scripted: QuotaRun) {
  let ahead = 0;
  const now = () => Date.now() + ahead;
  const inHours = (hours: number) => new Date(now() + hours * HOUR).toISOString();
  const entries: ProviderEntry[] = agents().map((entry) => ({
    ...entry,
    capabilities: { ...entry.capabilities, reportsQuota: true },
  }));
  const setUsed = (profileId: string, usedPercent: number, hours: number | null): void => {
    const resetsAt = hours === null ? null : inHours(hours);
    const five = {
      id: "five_hour",
      label: "5-hour window",
      usedPercent,
      resetsAt,
      pool: null,
      minutes: 300,
    };
    const readAt = new Date(now()).toISOString();
    const entry = entries.find(({ profile }) => profile.id === profileId)!;
    entry.quota = { profileId, windows: [five], readAt, source: "cli-call" };
  };
  for (const { profile } of entries) setUsed(profile.id, 0, 5);
  for (const [id, [percent, hours]] of Object.entries(scripted.used ?? {})) {
    setUsed(id, percent, hours);
  }
  const limit: Limit = (hours) => ({
    runId: "tr-limit",
    status: "failed",
    finalText: "",
    failure: {
      class: "usage_limit",
      message: "You have reached your limit",
      retryable: false,
      ...(hours === null ? {} : { resetsAt: inHours(hours) }),
    },
    tokens: null,
  });

  const script: TurnScript = (turn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      const tasks = [{ ...ALPHA, ...scripted.plan }];
      return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
    }
    if (role === "reviewer") {
      return scripted.reviewer?.(turn, limit) ?? fencedBlock("chorus-verdict", PASS);
    }
    if (role === "judge") return scripted.judge!(turn, limit);
    if (scripted.worker !== undefined) return scripted.worker(turn, limit);
    write(turn, "alpha.txt");
    return result();
  };
  const clock = () => new Date(now()).toISOString();
  const harness = createTeamHarness({ entries, script, clock });
  let service: TeamService = harness.service;
  const run = await service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      reviewersPerTask: 1,
      routing: routedTo([CLAUDE]),
      ...scripted.options,
    }),
  });
  const task = (): TeamTask => harness.rig.store.listTeamTasks(run.id)[0]!;
  const until = (predicate: (task: TeamTask) => boolean) =>
    harness.waitForTask(run.id, "alpha", predicate, WAIT_MS);
  return {
    harness,
    run,
    task,
    until,
    setUsed,
    service: () => service,
    waits: () => until((entry) => entry.parked !== undefined),
    /** Time goes by, and then every account's quota is read as it is each minute. */
    pass: (hours: number) => {
      ahead += hours * HOUR;
      service.notifyQuotaUpdated();
    },
    readQuotas: () => service.notifyQuotaUpdated(),
    /** Time that goes by during a turn. */
    workFor: (hours: number) => {
      ahead += hours * HOUR;
    },
    /** Uriel stops and starts again; nothing is known of the quotas until they are read. */
    restart: async () => {
      await service.shutdown();
      for (const entry of entries) entry.quota = null;
      service = harness.rebuildService(script);
      service.recoverOnStartup();
    },
    turnsOf: (role: string) => harness.turns.filter((turn) => turn.thread.team?.role === role),
    messages: () => harness.rig.store.listTeamMessages(run.id, { limit: 100 }),
    file: (name: string) => {
      const { integrationBranch } = harness.rig.store.getTeamRun(run.id)!;
      return harness.repo.git("show", `${integrationBranch}:${name}`);
    },
    settle: () =>
      harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS),
  };
}
