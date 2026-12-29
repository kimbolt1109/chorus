import {
  decideReview,
  isSameModelRef,
  noChangeVerdict,
  type Project,
  type ReviewSeat,
  type ReviewVerdict,
  type TeamAction,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { FolderRefusedError } from "./folderGuard.js";
import type { FolderSettings } from "./folderSettings.js";
import { restartsAtRound } from "./interruptedTasks.js";
import { LeftByCheckError } from "./leftByChecks.js";
import { sayOutOfQuota } from "./quotaStops.js";
import { askReviewer, ReviewerOutOfQuotaError } from "./reviewerTurn.js";
import { openReviewRound, type RoundMaterial } from "./reviewRoundOpening.js";
import type { TeamChecks } from "./teamChecks.js";
import { NOOP_HANDOFF_RECORDER } from "./teamHandoffs.js";
import { NOOP_LESSON_GUIDE, scoreFirstReview } from "./teamLessons.js";
import type { TeamPersistence } from "./teamPersistence.js";
import type { HandoffRecorderPort, LessonGuidePort } from "./teamPorts.js";
import { describeError, type TeamSessionPool } from "./teamSessionPool.js";

export interface TeamReviewRoundsDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed">;
  pool: TeamSessionPool;
  checks: TeamChecks;
  logger?: Logger;
  /** Records each reviewer as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
  /** Told how each task's first review went. */
  lessons?: LessonGuidePort;
}

type StartReviewsAction = Extract<TeamAction, { type: "start_reviews" }>;
type SeatReviewersAction = Extract<TeamAction, { type: "seat_reviewers" }>;

interface OpenRound {
  run: TeamRun;
  project: Project;
  /** The task as it was when the round opened. */
  task: TeamTask;
  number: number;
  signal: AbortSignal;
  onSettled: () => void;
  /** Resolves to null when the round ended before any reviewer could start. */
  material: Promise<RoundMaterial | null>;
  isOpening: boolean;
  isOver: boolean;
  /** Reviewers whose session is open or about to open. */
  sessions: number;
  /** Those and the ones whose folder is still being looked at. */
  reviewing: number;
  /**
   * The account of the last reviewer, whose slot is kept until the round is closed: the fix of what
   * it rejected goes before new work.
   */
  lastSlot: string | null;
  errors: string[];
  /** The reviewers who ran out of quota and are waited for. */
  cutOff: string[];
  /** Nobody could stand in for them, and nobody knows when they have quota again. */
  isOutOfQuota: boolean;
  /** Why no reviewer may open in the task's folder any more. */
  refusal: string | null;
}

/**
 * Runs the review rounds of one team run. A round opens with the reviewers that have a session now;
 * the others join as the scheduler finds them one, and the last to answer closes the round.
 */
export class TeamReviewRounds {
  private readonly rounds = new Map<string, OpenRound>();
  private readonly logger: Logger;
  private readonly handoffs: HandoffRecorderPort;

  constructor(private readonly deps: TeamReviewRoundsDeps) {
    this.logger = deps.logger ?? getLogger("teams.reviews");
    this.handoffs = deps.handoffs ?? NOOP_HANDOFF_RECORDER;
  }

  open(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    action: StartReviewsAction,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    const { pool, persistence } = this.deps;
    const { reviewers, waiting = [] } = action;
    // All of it in one write, before anybody is at work: a pass that cannot save it is made again.
    persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "in_review",
      reviewRound: action.round,
      reviewPanel: { round: action.round, seats: seatsFor(reviewers, waiting) },
      ...restartsAtRound(current, action.round),
      escalation: null,
      mergeGap: undefined,
    }));
    const round: OpenRound = {
      run,
      project,
      task,
      number: action.round,
      signal,
      onSettled,
      material: Promise.resolve(null),
      isOpening: true,
      isOver: false,
      sessions: 0,
      reviewing: 0,
      lastSlot: null,
      errors: [],
      cutOff: [],
      isOutOfQuota: false,
      refusal: null,
    };
    this.rounds.set(task.id, round);
    const panel = [...reviewers, ...waiting];
    if (this.answeredBefore(round) + panel.length < run.options.reviewersPerTask) {
      this.sayFewerReviewers(round, panel.length);
    }
    pool.active.checkingReview = true;
    round.material = this.prepare(round, panel);
    this.startReviewers(round, reviewers, action.sharedAuthorship === true);
    pool.track(
      round.material.then(() => {
        round.isOpening = false;
        pool.active.checkingReview = false;
        this.closeWhenDone(round);
        onSettled();
      }),
    );
  }

  /** Lets more reviewers join the open round of a task. */
  seat(task: TeamTask, action: SeatReviewersAction): void {
    const round = this.rounds.get(task.id);
    if (round === undefined) return;
    const seatsBefore = this.seatsOf(round).length;
    this.seatPanel(round, action.reviewers, action.waiting, action.sharedAuthorship === true);
    const seats = this.seatsOf(round).length;
    if (seats < seatsBefore) {
      this.sayFewerReviewers(round, seats);
      round.errors.push(...round.cutOff);
      round.isOutOfQuota = round.cutOff.length > 0;
    }
    round.cutOff.splice(0, action.reviewers.length);
    this.closeWhenDone(round);
    // Giving up the last open seat can end the round, and then no reviewer is left to say so.
    if (round.isOver) round.onSettled();
  }

  /** How many reviewers of a task are at work, or wait for a provider that does not answer. */
  reviewersOf(taskId: string): number {
    return this.rounds.get(taskId)?.reviewing ?? 0;
  }

  /** Whether nobody is at work in the round of a task. */
  canLeave(taskId: string): boolean {
    const round = this.rounds.get(taskId);
    return round === undefined || !(round.isOpening || round.reviewing > 0);
  }

  /** Ends such a round. */
  leave(taskId: string): void {
    const round = this.rounds.get(taskId);
    if (round !== undefined) this.end(round);
  }

  /** `waiting` replaces those who have waited until now. */
  private seatPanel(
    round: OpenRound,
    reviewers: readonly ReviewSeat[],
    waiting: readonly ReviewSeat[],
    sharedAuthorship: boolean,
  ): void {
    const { run, task, number } = round;
    const seats = [
      ...this.seatsOf(round).filter((seat) => seat.seated),
      ...seatsFor(reviewers, waiting, round.cutOff.length > reviewers.length),
    ];
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      reviewPanel: { round: number, seats },
      parked: reviewers.length > 0 ? undefined : current.parked,
    }));
    this.startReviewers(round, reviewers, sharedAuthorship);
  }

  private startReviewers(
    round: OpenRound,
    reviewers: readonly ReviewSeat[],
    sharedAuthorship: boolean,
  ): void {
    if (sharedAuthorship && reviewers.length > 0) {
      const names = reviewers.map((reviewer) => reviewer.ref.profileId).join(", ");
      this.say(
        round,
        `no other provider is left to review round ${round.number}, so ${names} reviews it although its provider wrote part of this branch.`,
      );
    }
    for (const reviewer of reviewers) this.startReviewer(round, reviewer);
  }

  private startReviewer(round: OpenRound, reviewer: ReviewSeat): void {
    const { pool } = this.deps;
    const { profileId } = reviewer.ref;
    pool.increment("reviewers", profileId);
    round.sessions += 1;
    round.reviewing += 1;
    let isClosed = false;
    const sessionClosed = (): void => {
      if (isClosed) return;
      isClosed = true;
      round.sessions -= 1;
      if (round.sessions === 0 && !this.isAwaitingReviewer(round)) {
        round.lastSlot = profileId;
        return;
      }
      pool.decrement("reviewers", profileId);
      round.onSettled();
    };
    pool.track(
      this.review(round, reviewer, sessionClosed).then(() => {
        sessionClosed();
        round.reviewing -= 1;
        this.closeWhenDone(round);
        if (round.reviewing === 0) this.releaseLastSlot(round);
        round.onSettled();
      }),
    );
  }

  private releaseLastSlot(round: OpenRound): void {
    if (round.lastSlot !== null) this.deps.pool.decrement("reviewers", round.lastSlot);
    round.lastSlot = null;
  }

  private async review(
    round: OpenRound,
    reviewer: ReviewSeat,
    onClosed: () => void,
  ): Promise<void> {
    const material = await round.material;
    if (material === null || round.signal.aborted) return;
    const { run, project, task, number, signal } = round;
    const deps = { ...this.deps, handoffs: this.handoffs };
    const onVerdict = (verdict: ReviewVerdict) => this.addVerdict(round, verdict);
    try {
      await askReviewer(deps, {
        run,
        project,
        task,
        round: number,
        reviewer,
        material,
        signal,
        onVerdict,
        onClosed,
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ReviewerOutOfQuotaError)
        await this.unseat(round, reviewer, error.message);
      else if (error instanceof FolderRefusedError) round.refusal = error.message;
      else round.errors.push(`${reviewer.ref.profileId}: ${describeError(error)}`);
    }
  }

  /** The round is not closed without the answer of this reviewer, or of one in its place. */
  private async unseat(round: OpenRound, { ref }: ReviewSeat, reason: string): Promise<void> {
    const { run, task, number, signal } = round;
    const { persistence } = this.deps;
    sayOutOfQuota(persistence, run.id, `Reviewer R${number}: ${task.planned.title}`, reason);
    await persistence.insist(() => {
      const seats = this.seatsOf(round).map((seat) =>
        isSameModelRef(seat.ref, ref) ? { ...seat, seated: false, isOwed: true } : seat,
      );
      persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        reviewPanel: { round: number, seats },
      }));
      round.cutOff.push(`${ref.profileId}: ${reason}`);
    }, signal);
  }

  /** Checks the work once for the whole round, and ends the round when there is nothing to judge. */
  private async prepare(
    round: OpenRound,
    panel: readonly ReviewSeat[],
  ): Promise<RoundMaterial | null> {
    const { run, project, task, number, signal } = round;
    const { pool } = this.deps;
    try {
      const opening = await openReviewRound(
        { ...this.deps, logger: this.logger },
        {
          run,
          project,
          task,
          round: number,
          hasReviewers: panel.length > 0,
          readsEnvFile:
            panel.length === 0
              ? pool.runLoadsEnvFile(run, task)
              : panel.some(({ ref }) => pool.readsProjectEnvFile(ref.profileId)),
          signal,
        },
      );
      if (opening === null || signal.aborted) return null;
      if (opening.kind === "ready") return opening.material;
      if (opening.kind === "unchanged") {
        await this.failUnchanged(round);
        return null;
      }
      if (opening.freshRetry) this.refuse(round, opening.reason);
      else this.giveUp(round, opening.reason);
    } catch (error) {
      if (!signal.aborted) this.failRound(round, error);
    }
    return null;
  }

  private closeWhenDone(round: OpenRound): void {
    if (round.isOver || round.isOpening || round.reviewing > 0 || round.signal.aborted) return;
    if (this.isAwaitingReviewer(round)) return;
    try {
      if (round.refusal === null) this.conclude(round);
      else this.refuse(round, round.refusal);
    } catch (error) {
      this.failRound(round, error);
    }
  }

  /** Whether somebody still has to take a seat before the round can close. */
  private isAwaitingReviewer(round: OpenRound): boolean {
    return round.refusal === null && this.seatsOf(round).some((seat) => !seat.seated);
  }

  private conclude(round: OpenRound): void {
    const { run, task, number, errors } = round;
    const verdicts = this.currentTask(round)?.verdicts.filter((v) => v.round === number) ?? [];
    // A round resumed after it lost a reviewer already holds some of its verdicts.
    const expected = this.answeredBefore(round) + this.seatsOf(round).length;
    if (errors.length === 0 && verdicts.length >= expected) {
      this.closeRound(round);
      return;
    }
    const detail = errors.join("; ") || "incomplete review panel";
    const facts = { runId: run.id, taskId: task.id, round: number, expected, errors };
    // A verdict that is missing can only add objections, so a rejection stands without it.
    const decided = decideReview(verdicts, number, run.options).outcome;
    if (verdicts.length > 0 && decided !== "passed") {
      const missing = `${expected - verdicts.length} of ${expected}`;
      const next =
        decided === "escalated"
          ? "Another reviewer rejected the work."
          : "Another reviewer rejected the work, so it goes back now.";
      this.logger.warn("a review round is decided without every reviewer", facts);
      this.say(round, `Review round ${number} is missing ${missing} verdicts (${detail}). ${next}`);
      this.closeRound(round);
      return;
    }
    const reason = `Review round ${number} incomplete (${verdicts.length}/${expected} verdicts): ${detail}`;
    this.logger.warn("review round failed or lost reviewer coverage", facts);
    this.say(round, reason);
    this.giveUp(round, reason, { reviewGap: true });
  }

  /** Scores the first round and hands the task back to the scheduler. */
  private closeRound(round: OpenRound): void {
    const { run, task, number } = round;
    if (number === 1) {
      const lessons = this.deps.lessons ?? NOOP_LESSON_GUIDE;
      scoreFirstReview(lessons, this.deps.persistence, run, task.id);
    }
    this.end(round);
    this.deps.pool.endPhase(run.id, task.id, (current) => ({
      ...current,
      status: "reviewed",
      reviewPanel: undefined,
    }));
  }

  /** An implementation with no change fails its round on that fact alone, so no reviewer is paid. */
  private async failUnchanged(round: OpenRound): Promise<void> {
    const { task, number } = round;
    const { idGenerator, clock } = this.deps.persistence;
    await this.addVerdict(
      round,
      noChangeVerdict({
        id: idGenerator(),
        taskId: task.id,
        round: number,
        threadId: task.activeThreadId ?? task.id,
        at: clock(),
      }),
    );
    this.say(round, "no file changed, so no reviewer was opened.");
    this.closeRound(round);
  }

  private failRound(round: OpenRound, error: unknown): void {
    const { run, task, number } = round;
    const checkLeft = error instanceof LeftByCheckError || undefined;
    const stays = checkLeft && task.branch ? `. The work stays on branch ${task.branch}` : "";
    const reason = `Review round ${number} failed: ${describeError(error)}${stays}`;
    const facts = { runId: run.id, taskId: task.id, round: number, error };
    this.logger.warn("review round threw unexpectedly", facts);
    this.say(round, reason);
    this.giveUp(round, reason, { checkLeft });
  }

  /** Agent settings changed in the folder: no agent opens there again, a fixing worker included. */
  private refuse(round: OpenRound, reason: string): void {
    this.end(round);
    this.deps.pool.refuseFolder(round.run.id, round.task, reason);
  }

  private giveUp(
    round: OpenRound,
    reason: string,
    marks: Pick<TeamTask, "checkLeft" | "reviewGap"> = {},
  ): void {
    this.end(round);
    const { run, task, isOutOfQuota } = round;
    const escalationCode = isOutOfQuota ? "no_quota" : undefined;
    this.deps.pool.escalateTask(run.id, task.id, reason, {
      ...marks,
      escalationCode,
      reviewPanel: undefined,
    });
  }

  private end(round: OpenRound): void {
    round.isOver = true;
    this.rounds.delete(round.task.id);
  }

  private addVerdict({ run, task, signal }: OpenRound, verdict: ReviewVerdict): Promise<unknown> {
    const { persistence } = this.deps;
    const add = (current: TeamTask): TeamTask => ({
      ...current,
      verdicts: [...current.verdicts, verdict],
    });
    return persistence.insist(() => persistence.updateTask(run.id, task.id, add), signal);
  }

  private answeredBefore({ task, number }: OpenRound): number {
    return task.verdicts.filter(({ round }) => round === number).length;
  }

  private currentTask({ run, task }: OpenRound): TeamTask | undefined {
    return this.deps.persistence.listTasks(run.id).find((entry) => entry.id === task.id);
  }

  private seatsOf(round: OpenRound) {
    return this.currentTask(round)?.reviewPanel?.seats ?? [];
  }

  private sayFewerReviewers(round: OpenRound, seats: number): void {
    const staffed = this.answeredBefore(round) + seats;
    const wanted = round.run.options.reviewersPerTask;
    this.say(
      round,
      `only ${staffed} of ${wanted} reviewers could be staffed for round ${round.number}.`,
    );
  }

  private say({ run, task }: OpenRound, text: string): void {
    this.deps.persistence.postSystem(run.id, `Task "${task.planned.id}": ${text}`);
  }
}

/** Seats for those who start now and those who wait. `isOwed`: an earlier reviewer was cut off. */
function seatsFor(
  reviewers: readonly ReviewSeat[],
  waiting: readonly ReviewSeat[],
  isOwed = false,
): NonNullable<TeamTask["reviewPanel"]>["seats"] {
  return [
    ...reviewers.map((seat) => ({ ...seat, seated: true })),
    ...waiting.map((seat) => ({ ...seat, seated: false, ...(isOwed ? { isOwed } : {}) })),
  ];
}
