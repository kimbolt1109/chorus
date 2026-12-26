import {
  ConflictError,
  NotFoundError,
  probabilityBetter,
  tallyTrial,
  judgeTrial,
  TRIAL_MAX_PER_SIDE,
  TRIAL_MIN_PER_SIDE,
  ValidationError,
  type Lesson,
  type LessonView,
  type PlaybookMode,
  type PlaybookSnapshot,
  type Reflection,
  type RpcParams,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { CouncilTurnRunner } from "@/domain/council/councilPorts.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type {
  LessonGuidePort,
  WorkerLessonRequest,
  WorkerLessons,
} from "@/domain/teams/teamPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { lessonsInUse, repeatForTask, selectForWorker } from "./lessonSelection.js";
import {
  hasTrialRoom,
  MAX_TRIALS,
  recordContest,
  recordReview,
  startTrial,
  startWaitingTrials,
  type RecordedLessons,
} from "./lessonTrials.js";
import type { PlaybookServicePort } from "./playbookPorts.js";
import { PlaybookStore } from "./playbookStore.js";
import { FINISHED_RUN_STATUSES, RunLearner } from "./runLearner.js";
import { failedOnBase, passedFirstTime } from "./runEvidence.js";

export interface PlaybookServiceDeps {
  readonly store: Store;
  readonly providers: Pick<ProviderRegistryPort, "listEntries">;
  readonly turns: CouncilTurnRunner;
  /** Read on every call, so a change in Settings applies to the next turn. */
  readonly mode: () => PlaybookMode;
  readonly clock: () => string;
  readonly newId: () => string;
  readonly logger?: Logger;
}

const NO_LESSONS: WorkerLessons = { rules: [], used: [], heldBack: [] };

/**
 * Uriel's own recursive loop: finished runs propose lessons, lessons are tried on half of the
 * matching tasks, and only the ones that help stay. A failure in here is logged and never reaches
 * the team run that called it.
 */
export class PlaybookService implements PlaybookServicePort, LessonGuidePort {
  private readonly playbook: PlaybookStore;
  private readonly logger: Logger;
  private readonly learner: RunLearner;

  constructor(private readonly deps: PlaybookServiceDeps) {
    this.playbook = new PlaybookStore(deps.store);
    this.learner = new RunLearner({ ...deps, playbook: this.playbook });
    this.logger = deps.logger ?? getLogger("playbook");
  }

  // Team engine side.

  forPlanner(run: TeamRun): readonly string[] {
    return this.guard("could not read the planner's lessons", [], () =>
      this.deps.mode() === "off"
        ? []
        : lessonsInUse(this.playbook.lessons(), "planner", run.projectId, null).map(
            (lesson) => lesson.rule,
          ),
    );
  }

  forWorker(request: WorkerLessonRequest): WorkerLessons {
    return this.guard("could not choose a worker's lessons", NO_LESSONS, () => {
      if (this.deps.mode() === "off") return NO_LESSONS;
      const { run, task, attempt } = request;
      const lessons = this.playbook.lessons();
      // A trial needs a result, and nothing scores a proposal or a worker that nobody reviews.
      const unreviewed = attempt === null && run.options.reviewersPerTask === 0;
      if (attempt === "proposal" || unreviewed) {
        const inUse = lessonsInUse(lessons, "builder", run.projectId, task.planned.kind);
        return { rules: inUse.map((lesson) => lesson.rule), used: [], heldBack: [] };
      }
      const earlier = attempt === null ? task.lessons?.[0] : undefined;
      if (earlier !== undefined) {
        const kind = task.planned.kind;
        return repeatForTask({ lessons, projectId: run.projectId, kind, earlier });
      }

      const { flipped, ...selection } = selectForWorker({
        lessons,
        projectId: run.projectId,
        kind: task.planned.kind,
        taskKey: taskKeyOf(run, task),
        attempt,
      });
      if (flipped.length > 0) {
        this.playbook.updateLessons((current) =>
          current.map((lesson) =>
            flipped.includes(lesson.id) ? { ...lesson, assigned: lesson.assigned + 1 } : lesson,
          ),
        );
      }
      return selection;
    });
  }

  taskReviewed(run: TeamRun, task: TeamTask): string[] {
    return this.guard("could not score a reviewed task", [], () => {
      const exposure = task.lessons?.find((entry) => entry.threadId === task.activeThreadId);
      const passed = passedFirstTime(run, task);
      if (exposure === undefined || passed === null) return [];
      const key = taskKeyOf(run, task);
      return this.record((lessons, at) => recordReview(lessons, { exposure, key, passed, at }));
    });
  }

  taskFailed(run: TeamRun, task: TeamTask, threadId: string): string[] {
    return this.guard("could not score a failed task", [], () => {
      const exposure = task.lessons?.find((entry) => entry.threadId === threadId);
      if (exposure === undefined || failedOnBase(run)) return [];
      const key = taskKeyOf(run, task);
      return this.record((lessons, at) =>
        recordReview(lessons, { exposure, key, passed: false, at }),
      );
    });
  }

  attemptsJudged(run: TeamRun, task: TeamTask, winnerThreadId: string): string[] {
    return this.guard("could not score judged attempts", [], () => {
      const exposures = task.lessons ?? [];
      const passed = passedFirstTime(run, task);
      if (passed === null) return [];
      const key = taskKeyOf(run, task);
      return this.record((lessons, at) =>
        recordContest(lessons, { exposures, winnerThreadId, passed, key, at }),
      );
    });
  }

  runSettled(runId: string, post: (text: string) => void): void {
    this.guard("could not start learning from a run", undefined, () => {
      if (this.deps.mode() === "off") return;
      this.learner.learnOnce(runId, (lessonIds) => {
        this.fillTrials();
        for (const lesson of this.playbook.lessons()) {
          if (!lessonIds.includes(lesson.id)) continue;
          post(
            lesson.status === "trial"
              ? `Playbook: trying a lesson from this run: "${lesson.rule}"`
              : `Playbook: this run suggests a lesson: "${lesson.rule}" Open Playbook to try it or discard it.`,
          );
        }
      });
    });
  }

  // API side.

  snapshot(): PlaybookSnapshot {
    const names = new Map(
      this.deps.store.listProjects().map((project) => [project.id, project.name]),
    );
    const latest = this.deps.store
      .listTeamRuns({})
      .find((run) => FINISHED_RUN_STATUSES.has(run.status));
    return {
      mode: this.deps.mode(),
      lessons: this.playbook.lessons().map((lesson) => toView(lesson, names)),
      reflections: this.playbook.reflections(),
      latestRunId: latest?.id ?? null,
      minPerSide: TRIAL_MIN_PER_SIDE,
      maxPerSide: TRIAL_MAX_PER_SIDE,
    };
  }

  save(params: RpcParams<"playbook.save">): Lesson {
    if (params.projectId !== null && this.deps.store.getProject(params.projectId) === null) {
      throw new NotFoundError("project", params.projectId);
    }
    const now = this.deps.clock();
    const rule = params.rule.replace(/\s+/g, " ").trim();
    const fields = {
      role: params.role,
      projectId: params.projectId,
      kinds: params.kinds ?? [],
      rule,
      why: params.why ?? "",
    };
    if (params.lessonId === undefined) {
      const created: Lesson = {
        id: this.deps.newId(),
        ...fields,
        origin: "user",
        sourceRunId: null,
        status: "in_use",
        assigned: 0,
        results: [],
        decision: { by: "user", reason: "You wrote it", at: now },
        createdAt: now,
        updatedAt: now,
      };
      this.playbook.updateLessons((lessons) => [created, ...lessons]);
      return created;
    }

    const existing = this.requireLesson(params.lessonId);
    if (existing.status === "trial" && params.role !== "builder") throw planTrialError();
    const changed: Lesson = { ...existing, ...fields, updatedAt: now };
    // Results belong to the wording and the tasks they were measured on.
    const sameTrial =
      existing.rule === rule &&
      existing.projectId === fields.projectId &&
      existing.kinds.join() === fields.kinds.join();
    const saved = sameTrial ? changed : { ...changed, assigned: 0, results: [] };
    this.replace(saved);
    return saved;
  }

  decide(params: RpcParams<"playbook.decide">): { ok: true } {
    const lesson = this.requireLesson(params.lessonId);
    const now = this.deps.clock();
    const byUser = (reason: string): Lesson["decision"] => ({ by: "user", reason, at: now });
    switch (params.action) {
      case "delete":
        this.playbook.updateLessons((lessons) => lessons.filter(({ id }) => id !== lesson.id));
        break;
      case "retire":
        this.replace({
          ...lesson,
          status: "retired",
          decision: byUser("You retired it"),
          updatedAt: now,
        });
        break;
      case "use":
        this.replace({
          ...lesson,
          status: "in_use",
          decision: byUser("You chose to use it"),
          updatedAt: now,
        });
        break;
      case "try":
        if (lesson.role !== "builder") throw planTrialError();
        if (lesson.status === "trial") break;
        if (!hasTrialRoom(this.playbook.lessons(), lesson)) {
          throw new ConflictError(
            `${MAX_TRIALS} lessons are already on trial here. Wait for one to finish, or retire one.`,
          );
        }
        this.replace(startTrial(lesson, now));
        break;
    }
    this.fillTrials();
    return { ok: true };
  }

  reflect(runId: string): Reflection {
    if (this.deps.mode() === "off") {
      throw new ConflictError("The playbook is off. Turn it on to learn from a run.");
    }
    return this.learner.learnNow(runId, () => this.fillTrials());
  }

  modeChanged(): void {
    this.fillTrials();
  }

  recoverOnStartup(): void {
    this.learner.recoverOnStartup();
  }

  shutdown(): Promise<void> {
    return this.learner.shutdown();
  }

  private record(add: (lessons: readonly Lesson[], at: string) => RecordedLessons): string[] {
    let notices: string[] = [];
    this.playbook.updateLessons((lessons) => {
      const recorded = add(lessons, this.deps.clock());
      notices = recorded.notices;
      return recorded.lessons;
    });
    if (notices.length > 0) this.fillTrials();
    return notices;
  }

  private fillTrials(): void {
    if (this.deps.mode() !== "auto") return;
    this.playbook.updateLessons((lessons) => startWaitingTrials(lessons, this.deps.clock()));
  }

  private requireLesson(lessonId: string): Lesson {
    const lesson = this.playbook.lessons().find((entry) => entry.id === lessonId);
    if (lesson === undefined) throw new NotFoundError("lesson", lessonId);
    return lesson;
  }

  private replace(lesson: Lesson): void {
    this.playbook.updateLessons((lessons) =>
      lessons.map((entry) => (entry.id === lesson.id ? lesson : entry)),
    );
  }

  private guard<T>(message: string, fallback: T, work: () => T): T {
    try {
      return work();
    } catch (error) {
      this.logger.warn(message, { error });
      return fallback;
    }
  }
}

function taskKeyOf(run: TeamRun, task: TeamTask): string {
  return `${run.id}/${task.id}`;
}

function toView(lesson: Lesson, projectNames: ReadonlyMap<string, string>): LessonView {
  const { used, heldBack } = tallyTrial(lesson.results);
  const compared = used.total > 0 && heldBack.total > 0;
  return {
    lesson,
    projectName: lesson.projectId === null ? null : (projectNames.get(lesson.projectId) ?? null),
    trial: {
      used,
      heldBack,
      confidence: compared ? probabilityBetter(used, heldBack) : null,
      reason: judgeTrial({ used, heldBack }).reason,
    },
  };
}

function planTrialError(): ValidationError {
  return new ValidationError(
    "A planner lesson cannot go on trial: a run makes one plan, so there is nothing to compare it with. Use it or retire it.",
  );
}
