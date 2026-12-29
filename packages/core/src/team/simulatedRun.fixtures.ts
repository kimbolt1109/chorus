import type { ModelRef } from "../provider/models.js";
import type { ProviderProfile } from "../provider/profiles.js";
import { isParked, MAX_PARKS } from "./parking.js";
import { nextTeamActions } from "./scheduler.js";
import { areasOverlap } from "./scheduling/areas.js";
import { isSameModelRef } from "./scheduling/modelRefs.js";
import type { ReviewSeat, SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import type { Random } from "./seededRandom.fixtures.js";
import { SimulatedQuota } from "./simulatedQuota.fixtures.js";
import { afterRestart, losesItsWork } from "./simulatedRestart.fixtures.js";
import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  modelRef,
  NOW,
  profile,
  reviewVerdict,
  routingTable,
  schedulerInput,
  teamTask,
} from "./team.fixtures.js";
import type { TeamOptions, TeamTask, TeamTaskStatus } from "./teamModel.js";

/** Statuses in which only the scheduler can move a task on. */
const WAITING: readonly TeamTaskStatus[] = [
  "ready",
  "awaiting_judge",
  "awaiting_review",
  "reviewed",
  "passed",
];
/** Decisions after which the driver asks for the next ones at once. */
const AT_ONCE = ["mark_task", "park_task", "hand_over", "seat_reviewers"];
const AREAS = ["src/a", "src/a/deep.ts", "src/b", "docs", "tests"];
const FAMILIES: ReadonlyArray<[string, ProviderProfile["kind"]]> = [
  [CLAUDE, "claude"],
  [CODEX, "codex"],
  [AGY, "acp"],
];

const MINUTE_MS = 60_000;

type Role = "workers" | "reviewers" | "judges";
type StartWorker = Extract<TeamAction, { type: "start_worker" }>;

interface OpenRound {
  /** When the check that comes before the reviewers is over. */
  checkedAt: number;
  reviewing: number;
  failed: number;
  /** Reviewers that ran into a limit and have no replacement at work yet. */
  cutOff: number;
  asked: Set<string>;
}

export interface SimulatedRun {
  /** How the run ended: checked as a whole, given up, or left with a task for the owner. */
  end: "integration" | "failed" | "owner";
  tasks: TeamTask[];
  /** Kinds of decision the scheduler took and what they were about, to show that a test saw them. */
  seen: Set<string>;
}

/**
 * Plays a whole team run against the scheduler with a random plan, random limits and a memory cap
 * that rises and falls. Throws when the scheduler breaks one of the rules it has to keep.
 */
export class RunSimulation {
  private readonly tasks: TeamTask[];
  private readonly options: Partial<TeamOptions>;
  private readonly profiles: ProviderProfile[];
  private readonly active: SchedulerInput["active"] = {
    workers: {},
    reviewers: {},
    judges: {},
    merging: false,
  };
  /** Sessions of other runs on the same accounts. */
  private readonly elsewhere: Record<string, number> = {};
  /** Sessions kept for attempts whose turn has not come. */
  private readonly kept: Record<string, number> = {};
  private readonly events: Array<{ at: number; run: () => void }> = [];
  private readonly holding = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly rounds = new Map<string, OpenRound>();
  /** Tasks that somebody has worked on, with that work still there. */
  private readonly begun = new Set<string>();
  /** When a task was given to whichever other account is open. */
  private readonly handedOverAt = new Map<string, number>();
  /** Goes up when Uriel starts again: what was running before is gone. */
  private life = 0;
  private readonly quota: SimulatedQuota;
  /** Agents that still fit in the free memory. */
  private room = 8;
  /** Checks that are running without a session. */
  private checks = 0;
  private now = 0;
  private end: SimulatedRun["end"] | null = null;

  constructor(private readonly random: Random) {
    this.quota = new SimulatedQuota(
      random,
      () => this.now,
      (minute, run) => this.at(minute, run),
    );
    this.profiles = FAMILIES.map(([id, kind]) =>
      profile(id, kind, { maxConcurrentSessions: random.int(1, 3) }),
    );
    const refs = this.profiles.flatMap(({ id }) => [modelRef(id, "m1"), modelRef(id, "m2")]);
    this.options = {
      maxParallel: random.int(1, 6),
      reviewersPerTask: random.int(0, 3),
      usageReserve: random.chance(0.5) ? "auto" : undefined,
      maxReviewRounds: random.int(1, 4),
      routing: routingTable({
        easy: refs,
        medium: refs,
        hard: refs,
        hardest: refs,
        // With one model for each account, a round can depend on a certain one of them.
        reviewers: random.chance(0.5) ? refs : refs.filter(({ model }) => model === "m1"),
        judges: refs,
      }),
    };
    this.tasks = Array.from({ length: random.int(1, 7) }, (_, index) => this.randomTask(index));
  }

  play(): SimulatedRun {
    this.scheduleWeather();
    this.kick();
    while (this.end === null) {
      const next = this.events.sort((a, b) => a.at - b.at).shift();
      if (next === undefined) {
        this.assert(!this.tasks.some((task) => isParked(task, this.clock())), "nothing wakes it");
        this.assert(!this.isWaiting(), "the run stopped with work left");
        this.end = "owner";
        break;
      }
      this.now = next.at;
      next.run();
      this.kick();
    }
    return { end: this.end, tasks: this.tasks, seen: this.seen };
  }

  private randomTask(index: number): TeamTask {
    const { random } = this;
    const topology = random.pick(["solo", "solo", "best_of_n", "debate", "pipeline"] as const);
    const stage = { brief: "Do it.", kind: "implement", difficulty: "medium" } as const;
    return teamTask(`t${index}`, "pending", {
      planned: {
        dependsOn: Array.from({ length: index }, (_, k) => `t${k}`).filter(() =>
          random.chance(0.25),
        ),
        area: random.subset(AREAS, 0).slice(0, 2),
        topology,
        ...(topology === "best_of_n" ? { n: random.int(2, 4) } : {}),
        ...(topology === "pipeline"
          ? { stages: ["s1", "s2"].map((id) => ({ ...stage, id, title: id })) }
          : {}),
      },
    });
  }

  /** Free memory and the accounts' use by other runs change on their own for a while. */
  private scheduleWeather(): void {
    if (this.random.chance(0.25)) {
      this.at(this.random.int(1, 60), () => {
        this.quota.spendForGood(this.random.pick(this.profiles).id);
      });
    }
    if (this.random.chance(0.3)) this.at(this.random.int(5, 90), () => this.restart());
    for (const { id } of this.profiles) if (this.random.chance(0.7)) this.quota.begin(id);
    for (let resets = this.random.int(0, 3); resets > 0; resets -= 1) {
      this.at(this.random.int(1, 60), () => this.quota.spend(this.random.pick(this.profiles).id));
    }
    for (let at = 0; at < 60; at += this.random.int(1, 8)) {
      this.at(at, () => {
        this.room = this.random.pick([0, 0, 1, 1, 2, 8]);
      });
      if (!this.random.chance(0.3)) continue;
      const { id, maxConcurrentSessions } = this.random.pick(this.profiles);
      this.at(at, () => {
        if (this.sessionsOn(id) >= maxConcurrentSessions) return;
        this.elsewhere[id] = (this.elsewhere[id] ?? 0) + 1;
        this.at(this.now + this.random.int(1, 20), () => {
          this.elsewhere[id] = (this.elsewhere[id] ?? 1) - 1;
        });
      });
    }
  }

  /** Once in a run, so that no task is cut off for ever. */
  private restart(): void {
    if (this.life > 0) return;
    this.seen.add("restart");
    this.life += 1;
    const { workers, reviewers, judges } = this.active;
    for (const counts of [workers, reviewers, judges, this.kept]) {
      for (const id of Object.keys(counts)) counts[id] = 0;
    }
    this.active.merging = false;
    this.active.checkingReview = false;
    this.rounds.clear();
    this.checks = 0;
    this.quota.forgetReadings();
    for (const task of [...this.tasks]) {
      if (losesItsWork(task)) this.begun.delete(task.id);
      const next = afterRestart(task);
      const isUnderWay = (next.pipeline?.completedStages.length ?? 0) > 0;
      if (next.status === "ready" && !isUnderWay) this.holding.delete(task.id);
      this.change(task.id, () => next);
    }
  }

  private clock(): number {
    return NOW + this.now * MINUTE_MS;
  }

  private kick(): void {
    let again = true;
    while (again && this.end === null) {
      const input = this.input();
      const actions = nextTeamActions(input);
      this.check(input, actions);
      for (const action of actions) this.seen.add(action.type);
      again = actions.some(({ type }) => AT_ONCE.includes(type));
      this.apply(actions);
    }
    const isQuiet =
      this.open() + this.checks === 0 &&
      !this.active.merging &&
      Object.values(this.elsewhere).every((count) => count === 0);
    if (this.end === null && isQuiet) {
      this.assert(!this.isWaiting(), "work is left, nothing is open and nothing starts");
    }
  }

  private input(): SchedulerInput {
    const sessions = Object.fromEntries(this.profiles.map(({ id }) => [id, this.sessionsOn(id)]));
    const maxParallel = this.options.maxParallel ?? 1;
    return schedulerInput([...this.tasks], {
      options: this.options,
      slotLimit: Math.min(maxParallel, Math.max(1, this.open() + this.room)),
      active: this.active,
      routing: {
        profiles: this.profiles.map((entry) => ({ profile: entry, capabilities: CAPABILITIES })),
        activeSessions: sessions,
        now: this.clock(),
        quota: this.quota.readings(),
        usageReserve: this.options.usageReserve,
      },
    });
  }

  private check(input: SchedulerInput, actions: TeamAction[]): void {
    const starts = actions.flatMap((action) => {
      if (action.type === "start_reviews" || action.type === "seat_reviewers") {
        return action.reviewers.map(({ ref }) => ref.model);
      }
      const isLater = action.type === "start_worker" && action.oneAtATime === true;
      if (isLater && (action.variant?.index ?? 0) > 0) return [];
      return ["start_worker", "start_pipeline_stage", "start_judge", "send_back"].includes(
        action.type,
      )
        ? [action.type]
        : [];
    });
    const limit = Math.max(this.open(), input.slotLimit ?? 0);
    this.assert(this.open() + starts.length <= limit, "more sessions are open than allowed");

    for (const action of actions) {
      if (action.type === "mark_task" && action.status === "escalated") {
        const { parkCount = 0 } = this.task(action.taskId);
        if (action.code === "no_quota" && parkCount >= MAX_PARKS) this.seen.add("worn_out");
        this.assertUnavoidable(input, action);
      }
      const hasBegun = "taskId" in action && this.begun.has(action.taskId);
      const broken = this.quota.brokenRule(input, action, hasBegun);
      this.assert(broken === null, broken ?? "");
    }
  }

  /** What is given up must be impossible even with every slot, account and file free. */
  private assertUnavoidable(
    input: SchedulerInput,
    { taskId, reason }: { taskId: string; reason?: string },
  ): void {
    const relaxed = nextTeamActions({
      ...input,
      slotLimit: input.run.options.maxParallel,
      tasks: input.tasks.map((task) =>
        task.id === taskId ? task : { ...task, status: "merged" as const },
      ),
      active: { workers: {}, reviewers: {}, judges: {}, merging: false },
      routing: { ...input.routing, activeSessions: {} },
    });
    const isHopeless = relaxed.some(
      (action) =>
        action.type === "mark_task" && action.taskId === taskId && action.status === "escalated",
    );
    this.assert(isHopeless, `${taskId} is given up although waiting would help: ${reason}`);
  }

  private apply(actions: TeamAction[]): void {
    const groups = new Map<string, StartWorker[]>();
    for (const action of actions) {
      switch (action.type) {
        case "mark_task":
          this.mark(action.taskId, action.status);
          break;
        case "park_task":
          this.park(action);
          break;
        case "hand_over":
          this.holding.delete(action.taskId);
          this.handedOverAt.set(action.taskId, this.now);
          this.mark(action.taskId, "ready", {
            attempts: 0,
            priorAttempt: {
              reason: "no quota",
              issues: [],
              keepsReview: true,
              branch: "team/kept",
              baseRef: "r",
            },
          });
          break;
        case "start_worker":
          groups.set(action.taskId, [...(groups.get(action.taskId) ?? []), action]);
          break;
        case "start_pipeline_stage":
          this.startStage(action.taskId, action.stageId, action.assignee);
          break;
        case "start_judge":
          this.resume(action.taskId);
          this.mark(action.taskId, "judging");
          this.session("judges", action.judge, (isCut) => {
            if (isCut) this.mark(action.taskId, "awaiting_judge");
            else this.takeDecision(action.taskId, action.judge);
          });
          break;
        case "start_reviews":
          this.openRound(action);
          break;
        case "seat_reviewers":
          this.seat(action.taskId, action.reviewers, action.waiting);
          break;
        case "send_back":
          this.fix(action.taskId);
          break;
        case "merge_task":
          this.merge(action.taskId);
          break;
        case "start_integration":
        case "fail_run":
          this.end = action.type === "fail_run" ? "failed" : "integration";
      }
    }
    for (const [taskId, group] of groups) this.startWorkers(taskId, group);
  }

  /** An attempt goes to review as it is. What a debate decided is still to be carried out. */
  private takeDecision(taskId: string, judge: ModelRef): void {
    if (this.task(taskId).planned.topology !== "debate") {
      this.mark(taskId, "awaiting_review", { assignee: judge });
      return;
    }
    this.holding.delete(taskId);
    this.mark(taskId, "ready", { approach: "decided" });
  }

  /** The task gives up its files until its account has quota again. */
  private park(action: Extract<TeamAction, { type: "park_task" }>): void {
    const { taskId, profileId, canStartAnyway } = action;
    this.holding.delete(taskId);
    this.assert(action.until > this.clock(), `${taskId} waits for a time that has passed`);
    const isRefused = this.handedOverAt.get(taskId) === this.now;
    this.assert(!isRefused, `${taskId} is handed over although nobody else may start it`);
    const isWorn = (this.task(taskId).parkCount ?? 0) >= MAX_PARKS;
    this.assert(!isWorn, `${taskId} waits once more after ${MAX_PARKS} waits in vain`);
    const [until, opensAt] = [action.until, action.opensAt].map((at) => new Date(at).toISOString());
    this.change(taskId, (task) => ({
      ...task,
      parked: { until: until!, opensAt: opensAt!, profileId, canStartAnyway },
      parkCount: (task.parkCount ?? 0) + 1,
    }));
    this.at((action.until - NOW) / MINUTE_MS, () => undefined);
    // Waits are long, so Uriel is often stopped in the middle of one.
    if (this.random.chance(0.4)) this.at(this.now + this.random.int(1, 30), () => this.restart());
  }

  /** A task that waited goes on, and holds its files again. */
  private resume(taskId: string): void {
    if (this.task(taskId).parked !== undefined) this.hold(taskId);
  }

  private startWorkers(taskId: string, group: StartWorker[]): void {
    const { approach, assignee: before, attempts, cutOffThreadId, planned } = this.task(taskId);
    const isOne = group.length === 1 && group[0]?.variant === null;
    if (approach !== undefined) {
      this.seen.add("carry_out");
      this.assert(isOne, `${taskId} is debated again although that was decided`);
    }
    const isCutOff = cutOffThreadId !== undefined;
    if (isCutOff) {
      this.seen.add("go_on");
      const isOwn = isOne && before !== null && isSameModelRef(before, group[0]!.assignee);
      const canChangeHands = planned.topology === "solo";
      this.assert(isOwn || canChangeHands, `${taskId} leaves the account that has its session`);
    }
    this.hold(taskId);
    this.begun.add(taskId);
    const keepsReview = isCutOff || this.task(taskId).priorAttempt?.keepsReview === true;
    this.mark(taskId, "running", {
      attempts: isCutOff ? attempts : attempts + 1,
      cutOffThreadId: undefined,
      ...(keepsReview ? {} : { reviewRound: 0, verdicts: [] }),
    });
    let left = group.length;
    let done = 0;
    const settle = (assignee: ModelRef, isCut: boolean) => {
      left -= 1;
      if (!isCut) done += 1;
      if (left > 0) return;
      if (done === 0) {
        this.holding.delete(taskId);
        this.mark(taskId, "ready", isOne ? { assignee, cutOffThreadId: "thread-1" } : {});
        return;
      }
      this.mark(taskId, done === 1 ? "awaiting_review" : "awaiting_judge", { assignee });
    };
    if (group[0]?.oneAtATime !== true) {
      for (const { assignee } of group) {
        this.session("workers", assignee, (isCut) => settle(assignee, isCut));
      }
      return;
    }
    const keep = ({ profileId }: ModelRef, change: number): void => {
      this.kept[profileId] = (this.kept[profileId] ?? 0) + change;
    };
    for (const { assignee } of group.slice(1)) keep(assignee, 1);
    const runNext = (index: number): void => {
      const assignee = group[index]?.assignee;
      if (assignee === undefined) return;
      if (index > 0) keep(assignee, -1);
      this.session("workers", assignee, (isCut) => {
        runNext(index + 1);
        settle(assignee, isCut);
      });
    };
    runNext(0);
  }

  private startStage(taskId: string, stageId: string, assignee: ModelRef): void {
    if (!this.holding.has(taskId)) this.hold(taskId);
    this.begun.add(taskId);
    const { pipeline, attempts } = this.task(taskId);
    this.mark(taskId, "running", { attempts: attempts + 1 });
    this.session("workers", assignee, (isCut) => {
      if (isCut) {
        if (pipeline === undefined) this.holding.delete(taskId);
        this.mark(taskId, "ready", { assignee: null });
        return;
      }
      const result = { summary: "", filesChanged: [], checks: [], openQuestions: [] };
      const completedStages = [
        ...(pipeline?.completedStages ?? []),
        { stageId, title: stageId, threadId: "thread-1", assignee, result, completedAt: "" },
      ];
      const isLast = completedStages.length === this.task(taskId).planned.stages?.length;
      this.mark(taskId, isLast ? "awaiting_review" : "ready", {
        assignee,
        attempts: 0,
        pipeline: {
          currentStageIndex: completedStages.length,
          worktreePath: "w",
          baseRef: "r",
          completedStages,
        },
      });
    });
  }

  private openRound(action: Extract<TeamAction, { type: "start_reviews" }>): void {
    const { taskId, round } = action;
    this.assert(this.active.checkingReview !== true, "two rounds are being checked at once");
    this.active.checkingReview = true;
    const isOwed = this.task(taskId).parked !== undefined;
    this.resume(taskId);
    const checkedAt = this.now + this.random.int(0, 6);
    // After a restart some may have answered this round already.
    const answered = this.task(taskId).verdicts.filter((verdict) => verdict.round === round);
    const asked = new Set(
      answered.map(({ reviewer }) => `${reviewer.profileId}/${reviewer.model}`),
    );
    const isMissed =
      isOwed && action.reviewers.length === 0 && asked.size < (this.options.reviewersPerTask ?? 0);
    this.assert(!isMissed, `${taskId} is reviewed without the reviewer that it waited for`);
    this.rounds.set(taskId, { checkedAt, reviewing: 0, failed: 0, cutOff: 0, asked });
    this.mark(taskId, "in_review", { reviewRound: round, reviewPanel: { round, seats: [] } });
    this.checks += 1;
    this.work(checkedAt, () => {
      this.checks -= 1;
      this.active.checkingReview = false;
      this.closeRound(taskId);
    });
    this.seat(taskId, action.reviewers, action.waiting ?? []);
  }

  private seat(taskId: string, reviewers: ReviewSeat[], waiting: ReviewSeat[]): void {
    const round = this.round(taskId);
    if (reviewers.length > 0) this.resume(taskId);
    const { reviewRound, reviewPanel } = this.task(taskId);
    const owed = round.cutOff > reviewers.length ? { isOwed: true } : {};
    round.cutOff = Math.max(0, round.cutOff - reviewers.length);
    const seats = [
      ...(reviewPanel?.seats ?? []).filter((seat) => seat.seated),
      ...reviewers.map((seat) => ({ ...seat, seated: true })),
      ...waiting.map((seat) => ({ ...seat, seated: false, ...owed })),
    ];
    this.change(taskId, (task) => ({
      ...task,
      reviewPanel: { round: reviewRound, seats },
      parked: reviewers.length > 0 ? undefined : task.parked,
    }));
    for (const { ref } of reviewers) {
      const model = `${ref.profileId}/${ref.model}`;
      this.assert(!round.asked.has(model), `${taskId} is reviewed twice by ${model} in one round`);
      round.asked.add(model);
      const isWanted = round.asked.size <= (this.options.reviewersPerTask ?? 0);
      this.assert(isWanted, `${taskId} is reviewed by more than its run asks for`);
      round.reviewing += 1;
      const from = Math.max(this.now, round.checkedAt);
      this.session(
        "reviewers",
        ref,
        (isCut) => {
          round.reviewing -= 1;
          if (isCut) this.unseat(taskId, ref);
          else if (this.random.chance(0.04)) round.failed += 1;
          else this.answer(taskId, reviewRound, ref);
          this.closeRound(taskId);
        },
        from,
      );
    }
    this.closeRound(taskId);
  }

  /** The reviewer ran into its limit, so its seat waits for quota or for somebody else. */
  private unseat(taskId: string, ref: ModelRef): void {
    const round = this.round(taskId);
    round.asked.delete(`${ref.profileId}/${ref.model}`);
    round.cutOff += 1;
    this.change(taskId, (task) => ({
      ...task,
      reviewPanel: {
        round: task.reviewRound,
        seats: (task.reviewPanel?.seats ?? []).map((seat) =>
          seat.ref === ref ? { ...seat, seated: false, isOwed: true } : seat,
        ),
      },
    }));
  }

  private answer(taskId: string, round: number, reviewer: ModelRef): void {
    const passed = this.random.chance(0.7);
    const verdict = reviewVerdict(taskId, round, {
      reviewer,
      ...(passed ? {} : { decision: "fail", score: 10 }),
    });
    this.change(taskId, (task) => ({ ...task, verdicts: [...task.verdicts, verdict] }));
  }

  private closeRound(taskId: string): void {
    const round = this.rounds.get(taskId);
    const { reviewPanel, verdicts, reviewRound } = this.task(taskId);
    if (round === undefined || round.reviewing > 0 || this.now < round.checkedAt) return;
    if (reviewPanel?.seats.some((seat) => !seat.seated) === true) return;
    this.rounds.delete(taskId);
    const rejected = verdicts.some((v) => v.round === reviewRound && v.decision === "fail");
    this.mark(taskId, round.failed > 0 && !rejected ? "escalated" : "reviewed");
  }

  private round(taskId: string): OpenRound {
    const round = this.rounds.get(taskId);
    if (round === undefined) throw new Error(`no round of ${taskId} is open`);
    return round;
  }

  private fix(taskId: string): void {
    const { assignee } = this.task(taskId);
    if (assignee === null) throw new Error("a fix needs a worker");
    this.resume(taskId);
    const { reviewRound, verdicts } = this.task(taskId);
    this.mark(taskId, "running");
    this.session("workers", assignee, (isCut) => {
      const now = this.task(taskId);
      const isKept = now.reviewRound === reviewRound && now.verdicts.length === verdicts.length;
      this.assert(isKept, `${taskId} lost a round or a verdict in a fix`);
      this.mark(taskId, isCut ? "reviewed" : "awaiting_review");
    });
  }

  private merge(taskId: string): void {
    this.assert(!this.active.merging, "two merges at once");
    this.active.merging = true;
    this.mark(taskId, "merging");
    this.work(this.now + 1, () => {
      this.mark(taskId, "merged");
      this.holding.delete(taskId);
      this.work(this.now + this.random.int(0, 6), () => {
        this.active.merging = false;
      });
    });
  }

  /** From here until its work is merged, no task on the same files may start. */
  private hold(taskId: string): void {
    const { area } = this.task(taskId).planned;
    for (const other of this.holding) {
      const overlaps = areasOverlap(area, this.task(other).planned.area);
      this.assert(!overlaps, `${taskId} starts on the files of ${other}, which is not merged`);
    }
    this.holding.add(taskId);
  }

  /** Sessions of this run and of others on one account, with those that are kept for later. */
  private sessionsOn(profileId: string): number {
    const { workers, reviewers, judges } = this.active;
    return [workers, reviewers, judges, this.elsewhere, this.kept]
      .map((counts) => counts[profileId] ?? 0)
      .reduce((total, count) => total + count, 0);
  }

  /** `onEnd` is told whether the account ran out of quota before the work was done. */
  private session(
    role: Role,
    ref: ModelRef,
    onEnd: (isCut: boolean) => void,
    from = this.now,
  ): void {
    const limit = this.profiles.find(({ id }) => id === ref.profileId)?.maxConcurrentSessions ?? 0;
    this.assert(this.sessionsOn(ref.profileId) < limit, `${ref.profileId} has a session too many`);
    const counts = this.active[role];
    counts[ref.profileId] = (counts[ref.profileId] ?? 0) + 1;
    this.work(from + this.random.int(1, 10), () => {
      this.quota.use(ref.profileId);
      onEnd(this.quota.cutsOff(ref.profileId));
      counts[ref.profileId] = (counts[ref.profileId] ?? 1) - 1;
    });
  }

  private mark(taskId: string, status: TeamTaskStatus, changes: Partial<TeamTask> = {}): void {
    if (status === "escalated" || status === "skipped") this.holding.delete(taskId);
    const isDone = ["awaiting_judge", "awaiting_review", "reviewed", "merged"].includes(status);
    this.change(taskId, (task) => ({
      ...task,
      ...(isDone ? { parkCount: 0 } : {}),
      ...changes,
      status,
      parked: undefined,
    }));
  }

  private change(taskId: string, update: (task: TeamTask) => TeamTask): void {
    const index = this.tasks.findIndex((task) => task.id === taskId);
    this.tasks[index] = update(this.task(taskId));
  }

  private task(taskId: string): TeamTask {
    const task = this.tasks.find((entry) => entry.id === taskId);
    if (task === undefined) throw new Error(`no task ${taskId}`);
    return task;
  }

  private at(at: number, run: () => void): void {
    this.events.push({ at, run });
  }

  /** Something that only this start of Uriel does. */
  private work(at: number, run: () => void): void {
    const { life } = this;
    this.at(at, () => {
      if (this.life === life) run();
    });
  }

  private open(): number {
    return [this.active.workers, this.active.reviewers, this.active.judges]
      .flatMap((counts) => Object.values(counts))
      .reduce((total, count) => total + count, 0);
  }

  private isWaiting(): boolean {
    return this.tasks.some(
      (task) =>
        !isParked(task, this.clock()) &&
        (WAITING.includes(task.status) || this.rounds.get(task.id)?.reviewing === 0),
    );
  }

  private assert(holds: boolean, rule: string): void {
    if (holds) return;
    const state = this.tasks.map(({ id, status }) => `${id}=${status}`).join(" ");
    throw new Error(`${rule} (minute ${this.now}, ${this.open()} open; ${state})`);
  }
}
