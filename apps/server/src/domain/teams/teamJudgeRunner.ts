import {
  agentsWithMode,
  buildJudgePrompt,
  eligibleWinners,
  JudgeBlockSchema,
  pickAssignee,
  routingFor,
  seededOrder,
  workerPreferences,
  type JudgeBlock,
  type ModelRef,
  type Project,
  type TaskResult,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { gatherEvidence, NO_EVIDENCE, type JudgeEvidence } from "./candidateEvidence.js";
import { sayOutOfQuota } from "./quotaStops.js";
import type { TeamChecks } from "./teamChecks.js";
import { readOnlyHandoff } from "./teamHandoffs.js";
import {
  buildRoutingContext,
  type AccountStates,
  type TeamPersistence,
} from "./teamPersistence.js";
import type { HandoffRecorderPort, HandoffTicket } from "./teamPorts.js";
import { describeError, type TeamSessionPool } from "./teamSessionPool.js";
import { isOutOfQuota, runStructuredTurn } from "./teamStructuredTurn.js";

export interface CandidateRecord {
  label: string;
  index: number;
  threadId: string;
  worktreePath: string | null;
  branch: string | null;
  assignee: ModelRef;
  result: TaskResult;
  diffStat: string;
  /** The commit this attempt's folder started from; null for a proposal. */
  baseRef: string | null;
}

export interface VariantTracker {
  mode: "attempt" | "proposal";
  expectedCount: number;
  settledCount: number;
  candidates: CandidateRecord[];
  errors: string[];
  /** Whether a usage limit ended one of the attempts. */
  isCutOff?: boolean;
}

export interface ImplementerRequest {
  dirSuffix: string;
  branchTag: string;
  title: string;
  /** What the judge of a debate decided, when that is what the worker carries out. */
  approach?: string;
  failPrefix: string;
  signal: AbortSignal;
}

/** The worker that carries out what a debate decided. */
export function debateImplementer(title: string) {
  return {
    branchTag: "-impl",
    title: `Implementer: ${title}`,
    failPrefix: "Debate implementer",
  };
}

export interface TeamJudgeRunnerDeps {
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  providers: ProviderRegistryPort;
  git: WorkspaceGit;
  checks: TeamChecks;
  pool: TeamSessionPool;
  variants: Map<string, VariantTracker>;
  getGlobalActiveSessions: () => Record<string, number>;
  accounts?: AccountStates;
  runImplementer: (
    run: TeamRun,
    project: Project,
    task: TeamTask,
    assignee: ModelRef,
    opts: ImplementerRequest,
  ) => Promise<void>;
  /** Records the judge as a GrokBot handoff; omitted means nothing is recorded. */
  handoffs?: HandoffRecorderPort;
}

/** Evaluates `best_of_n` and `debate` candidates, cleans up losers, and dispatches debate implementers. */
export class TeamJudgeRunner {
  constructor(private readonly deps: TeamJudgeRunnerDeps) {}

  dispatchJudge(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
    onSettled: () => void,
  ): void {
    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "judging",
      escalation: null,
    }));
    this.deps.pool.increment("judges", judge.profileId);
    this.deps.pool.track(this.runJudgeFlow(run, project, task, judge, signal).finally(onSettled));
  }

  private async runJudgeFlow(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    judge: ModelRef,
    signal: AbortSignal,
  ): Promise<void> {
    let judgeSlotHeld = true;
    let judgeThreadId: string | null = null;
    const releaseJudgeSlot = (): void => {
      if (!judgeSlotHeld) return;
      judgeSlotHeld = false;
      this.deps.pool.decrement("judges", judge.profileId);
    };

    const tracker = this.deps.variants.get(task.id);
    let handoff: HandoffTicket | null = null;
    // The judge has no worktree of its own, so there is nothing to measure its boundary against.
    const finishHandoff = async (): Promise<void> => {
      const open = handoff;
      handoff = null;
      await open?.complete(() => Promise.resolve([]));
    };
    try {
      if (tracker === undefined || tracker.candidates.length === 0) {
        this.deps.pool.escalateTask(
          run.id,
          task.id,
          "No candidates available for judge evaluation",
        );
        return;
      }
      const mode = tracker.mode === "proposal" ? "debate" : "best_of_n";
      const evidence =
        mode === "best_of_n"
          ? await gatherEvidence(this.deps, run, project, task, tracker.candidates, signal)
          : NO_EVIDENCE;
      if (signal.aborted) return;
      const eligible = this.eligibleLabels(run.id, task, tracker.candidates, evidence);
      const only = mode === "best_of_n" && eligible.size === 1;
      if (only) {
        const winner = tracker.candidates.find((c) => eligible.has(c.label))!;
        releaseJudgeSlot();
        this.deps.variants.delete(task.id);
        this.deps.persistence.postSystem(
          run.id,
          `Only attempt ${winner.label} can win for "${task.planned.id}": the others changed nothing or fail a check it passes, so no judge was asked.`,
        );
        await this.takeAttempt(run.id, project.path, task.id, tracker.candidates, winner);
        return;
      }
      handoff =
        this.deps.handoffs?.open(
          readOnlyHandoff(task, judge, "chair", `Judge candidates: ${task.planned.title}`),
        ) ?? null;

      const seed = this.deps.persistence.idGenerator();
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        judgeSeed: seed,
      }));
      const shown = seededOrder(tracker.candidates, seed, (c) => c.label);
      const opened = this.deps.pool.openAgentThread({
        runId: run.id,
        projectId: project.id,
        taskId: task.id,
        role: "judge",
        title: `Judge: ${task.planned.title}`,
        modelRef: judge,
        mode: "plan",
        worktree: null,
      });
      judgeThreadId = opened.thread.id;

      const outcome = await runStructuredTurn({
        threads: this.deps.threads,
        threadId: opened.thread.id,
        prompt: buildJudgePrompt({
          goal: run.goal,
          task: task.planned,
          mode,
          candidates: shown.map((c) => ({
            label: c.label,
            result: c.result,
            diffStat: c.diffStat,
            diff: evidence.byLabel.get(c.label)?.diff,
            check: evidence.byLabel.get(c.label)?.check,
          })),
          eligible: shown.filter((c) => eligible.has(c.label)).map((c) => c.label),
          failedBefore: shown
            .filter((c) => evidence.byLabel.get(c.label)?.failedBefore)
            .map((c) => c.label),
        }),
        tag: "chorus-judge",
        schema: JudgeBlockSchema,
        mcpServers: opened.mcpServers,
        signal,
        seat: this.deps.pool.seats.of("judges", judge.profileId),
        validate: (candidate) => validateJudgeBlock(candidate, eligible, mode),
      });

      judgeThreadId = null;
      await this.deps.pool.closeThread(opened.thread.id);
      releaseJudgeSlot();
      await finishHandoff();

      if (isOutOfQuota(outcome) && !signal.aborted) {
        // The candidates stay as they are, for another judge or for this one after the reset.
        sayOutOfQuota(this.deps.persistence, run.id, opened.thread.title, outcome.reason);
        this.deps.persistence.updateTask(run.id, task.id, (current) => ({
          ...current,
          status: "awaiting_judge",
        }));
        return;
      }
      if (!outcome.ok) {
        if (!signal.aborted) {
          await this.abortCandidates(
            run.id,
            project.path,
            task.id,
            tracker,
            `Judge failed: ${outcome.reason}`,
          );
        }
        return;
      }
      if (signal.aborted) return;

      const block = outcome.value;
      this.deps.variants.delete(task.id);
      const winner =
        tracker.candidates.find((c) => c.label === block.winner) ?? tracker.candidates[0]!;
      const synthesis = block.synthesis.trim();
      const note =
        synthesis === ""
          ? `Judge selected ${winner.label} for "${task.planned.id}": ${block.reasons}`
          : `Judge selected ${winner.label} for "${task.planned.id}": ${block.reasons}\n\nSynthesis:\n${synthesis}`;
      this.deps.persistence.postMessage(
        run.id,
        { role: "judge", label: opened.thread.title, threadId: opened.thread.id },
        "all",
        note,
      );

      if (mode === "best_of_n") {
        await this.takeAttempt(run.id, project.path, task.id, tracker.candidates, winner);
        return;
      }

      await this.runDebateImplementer(run, project, task, winner.assignee, synthesis, signal);
    } catch (error) {
      if (!signal.aborted) {
        const reason = `Judge failed: ${describeError(error)}`;
        if (tracker !== undefined && this.deps.variants.get(task.id) === tracker) {
          await this.abortCandidates(run.id, project.path, task.id, tracker, reason);
        } else {
          this.deps.pool.escalateTask(run.id, task.id, reason);
        }
      }
    } finally {
      releaseJudgeSlot();
      if (judgeThreadId !== null) await this.deps.pool.closeThread(judgeThreadId);
      await finishHandoff();
    }
  }

  /** The labels that may win on what Uriel saw; says which attempts that rules out. */
  private eligibleLabels(
    runId: string,
    task: TeamTask,
    candidates: readonly CandidateRecord[],
    evidence: JudgeEvidence,
  ): Set<string> {
    const outcomes = candidates.map(({ label }) => {
      const seen = evidence.byLabel.get(label);
      return {
        label,
        changed: seen?.changed ?? true,
        checkPassed: seen?.check?.passed ?? null,
        failedBefore: seen?.failedBefore ?? false,
      };
    });
    const labels = eligibleWinners(outcomes, { needsChange: task.planned.kind === "implement" });
    if (labels.length > 1 && labels.length < candidates.length) {
      this.deps.persistence.postSystem(
        runId,
        `Only attempts ${labels.join(", ")} can win for "${task.planned.id}": the others changed nothing or fail a check that passes elsewhere.`,
      );
    }
    return new Set(labels);
  }

  /** Makes one attempt the task's work and sends it to review; the other folders go. */
  private async takeAttempt(
    runId: string,
    projectPath: string,
    taskId: string,
    candidates: readonly CandidateRecord[],
    winner: CandidateRecord,
  ): Promise<void> {
    await this.cleanupLosingCandidates(projectPath, candidates, winner.threadId);
    this.deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      activeThreadId: winner.threadId,
      branch: winner.branch,
      assignee: winner.assignee,
      result: winner.result,
      status: "awaiting_review",
    }));
  }

  private async runDebateImplementer(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    preferred: ModelRef,
    synthesis: string,
    signal: AbortSignal,
  ): Promise<void> {
    const live = buildRoutingContext({
      entries: this.deps.providers.listEntries(),
      now: this.deps.persistence.now(),
      options: run.options,
      activeSessions: this.deps.getGlobalActiveSessions(),
      workerMode: project.defaultMode,
      accounts: this.deps.accounts,
    });
    const routing = routingFor(task, live);
    const prefs = workerPreferences(run.options.routing, task.planned, preferred);
    const assignee = pickAssignee(agentsWithMode(prefs, routing.workerMode, routing), routing);

    if (assignee === null) {
      // The scheduler starts it when somebody can, or says why nobody will.
      this.deps.persistence.updateTask(run.id, task.id, (current) => ({
        ...current,
        status: "ready",
        assignee: preferred,
        approach: synthesis,
      }));
      return;
    }

    this.deps.persistence.updateTask(run.id, task.id, (current) => ({
      ...current,
      status: "running",
      assignee,
    }));
    this.deps.pool.increment("workers", assignee.profileId);
    try {
      await this.deps.runImplementer(run, project, task, assignee, {
        ...debateImplementer(task.planned.title),
        dirSuffix: `impl-a${task.attempts}`,
        approach: synthesis,
        signal,
      });
    } finally {
      this.deps.pool.decrement("workers", assignee.profileId);
    }
  }

  private async cleanupLosingCandidates(
    projectPath: string,
    candidates: readonly CandidateRecord[],
    winnerThreadId: string,
  ): Promise<void> {
    const losers = candidates.filter((c) => c.threadId !== winnerThreadId);
    await Promise.all(
      losers.map(async (loser) => {
        await this.deps.pool.closeThread(loser.threadId);
        if (loser.worktreePath !== null) {
          await this.deps.pool.removeWorktreeSafely(projectPath, loser.worktreePath);
        }
      }),
    );
  }

  private async abortCandidates(
    runId: string,
    projectPath: string,
    taskId: string,
    tracker: VariantTracker,
    reason: string,
  ): Promise<void> {
    this.deps.variants.delete(taskId);
    await Promise.all(
      tracker.candidates.map(async (candidate) => {
        await this.deps.pool.closeThread(candidate.threadId);
        if (candidate.worktreePath !== null) {
          await this.deps.pool.removeWorktreeSafely(projectPath, candidate.worktreePath);
        }
      }),
    );
    this.deps.pool.escalateTask(runId, taskId, reason);
  }
}

export function validateJudgeBlock(
  block: JudgeBlock,
  validLabels: ReadonlySet<string>,
  mode: "best_of_n" | "debate",
): { ok: true } | { ok: false; reason: string } {
  if (!validLabels.has(block.winner)) {
    return {
      ok: false,
      reason: `winner "${block.winner}" is not one of the valid labels: ${[...validLabels].join(", ")}`,
    };
  }
  if (mode === "debate" && block.synthesis.trim() === "") {
    return { ok: false, reason: 'debate judge must provide a non-empty "synthesis"' };
  }
  return { ok: true };
}
