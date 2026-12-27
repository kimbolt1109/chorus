import {
  ConflictError,
  hasSomethingToLearn,
  NotFoundError,
  profileHeadroom,
  withoutReserve,
  screenLesson,
  ValidationError,
  type KnownLesson,
  type Lesson,
  type LessonDraft,
  type ModelRef,
  type Project,
  type Reflection,
  type RunEvidence,
  type TeamRun,
  type TeamRunStatus,
} from "@chorus/core";

import type { CouncilTurnRunner } from "@/domain/council/councilPorts.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { buildRoutingContext } from "@/domain/teams/teamPersistence.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import type { PlaybookStore } from "./playbookStore.js";
import { collectEvidence, evidenceKey } from "./runEvidence.js";
import { reflectOnRun } from "./runReflector.js";

export interface RunLearnerDeps {
  readonly store: Store;
  readonly playbook: PlaybookStore;
  readonly providers: Pick<ProviderRegistryPort, "listEntries">;
  readonly turns: CouncilTurnRunner;
  readonly clock: () => string;
  readonly newId: () => string;
  readonly logger?: Logger;
}

/** A run in one of these has nothing left to do, so what happened in it can be judged. */
export const FINISHED_RUN_STATUSES: ReadonlySet<TeamRunStatus> = new Set([
  "awaiting_final_approval",
  "completed",
  "failed",
]);

const STOPPED_NOTE = "Uriel stopped before this finished. Learn from the run again to retry.";

interface FoundRun {
  readonly run: TeamRun;
  readonly project: Project;
  readonly evidence: RunEvidence;
}

/** Turns finished runs into proposed lessons: evidence, one read-only turn, then the screen. */
export class RunLearner {
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly deps: RunLearnerDeps) {
    this.logger = deps.logger ?? getLogger("playbook.learner");
  }

  /** Looks at a run that just finished, unless it was clean or this evidence was seen before. */
  learnOnce(runId: string, onLessons: (lessonIds: readonly string[]) => void): void {
    if (this.controller.signal.aborted) return;
    const found = this.readRun(runId);
    if (found === null || !hasSomethingToLearn(found.evidence)) return;
    const key = evidenceKey(found.evidence);
    const seen = this.deps.playbook
      .reflections()
      .some((entry) => entry.runId === runId && entry.evidenceKey === key);
    if (!seen) this.startReflection(found, key, onLessons);
  }

  /** Looks at a run because the user asked, and says why when it cannot. */
  learnNow(runId: string, onLessons: (lessonIds: readonly string[]) => void): Reflection {
    const found = this.readRun(runId);
    if (found === null) throw new NotFoundError("team run", runId);
    if (!FINISHED_RUN_STATUSES.has(found.run.status)) {
      throw new ConflictError("This run is still going. Learn from it once it has finished.");
    }
    if (!hasSomethingToLearn(found.evidence)) {
      throw new ValidationError(
        "Every task in this run passed the first time, so there is nothing to learn from it.",
      );
    }
    const active = this.deps.playbook
      .reflections()
      .find((entry) => entry.runId === runId && entry.status === "running");
    return active ?? this.startReflection(found, evidenceKey(found.evidence), onLessons);
  }

  /** Settles reflections that a restart cut off. */
  recoverOnStartup(): void {
    for (const reflection of this.deps.playbook.reflections()) {
      if (reflection.status !== "running") continue;
      this.deps.playbook.saveReflection({ ...reflection, status: "failed", note: STOPPED_NOTE });
    }
  }

  async shutdown(): Promise<void> {
    this.controller.abort();
    await Promise.allSettled([...this.running]);
  }

  private startReflection(
    found: FoundRun,
    key: string,
    onLessons: (lessonIds: readonly string[]) => void,
  ): Reflection {
    const { run, project, evidence } = found;
    const model = this.chooseModel(run);
    const reflection: Reflection = {
      id: this.deps.newId(),
      runId: run.id,
      projectId: project.id,
      goal: run.goal,
      model: model.ref,
      status: model.problem === null ? "running" : "failed",
      note: model.problem ?? "",
      lessonIds: [],
      evidenceKey: key,
      inputTokens: 0,
      outputTokens: 0,
      at: this.deps.clock(),
    };
    this.deps.playbook.saveReflection(reflection);
    if (model.problem === null)
      this.track(this.runReflection(reflection, project, evidence, onLessons));
    return reflection;
  }

  private async runReflection(
    reflection: Reflection,
    project: Project,
    evidence: RunEvidence,
    onLessons: (lessonIds: readonly string[]) => void,
  ): Promise<void> {
    try {
      const known = this.deps.playbook
        .lessons()
        .filter((lesson) => lesson.projectId === null || lesson.projectId === project.id);
      const turn = await reflectOnRun({
        turns: this.deps.turns,
        reflectionId: reflection.id,
        model: reflection.model,
        evidence,
        known: known.map(toKnown),
        signal: this.controller.signal,
      });
      const drafts: Array<{ draft: LessonDraft | null; projectId: string | null }> = [
        { draft: turn.block.anyProject, projectId: null },
        { draft: turn.block.thisProject, projectId: project.id },
      ];
      const notes = [turn.block.note.trim()];
      const lessonIds: string[] = [];
      for (const { draft, projectId } of drafts) {
        if (draft === null) continue;
        const outcome = this.propose(draft, projectId, project, evidence, reflection.runId);
        if (outcome.ok) lessonIds.push(outcome.id);
        else notes.push(`Refused "${draft.rule}": ${outcome.reason}.`);
      }
      this.deps.playbook.saveReflection({
        ...reflection,
        status: "done",
        note: notes.join(" "),
        lessonIds,
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
      });
      if (lessonIds.length > 0) onLessons(lessonIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn("could not learn from a run", { runId: reflection.runId, error });
      const note = this.controller.signal.aborted ? STOPPED_NOTE : message;
      this.deps.playbook.saveReflection({ ...reflection, status: "failed", note });
    }
  }

  private propose(
    draft: LessonDraft,
    projectId: string | null,
    project: Project,
    evidence: RunEvidence,
    runId: string,
  ): { ok: true; id: string } | { ok: false; reason: string } {
    const now = this.deps.clock();
    const id = this.deps.newId();
    let refused: string | null = null;
    this.deps.playbook.updateLessons((lessons) => {
      const screened = screenLesson(draft, {
        projectId,
        projectName: project.name,
        projectPath: project.path,
        taskIds: evidence.tasks.map((task) => task.id),
        knownRules: lessons
          .filter((lesson) => lesson.projectId === null || lesson.projectId === projectId)
          .map((lesson) => lesson.rule),
      });
      if (!screened.ok) {
        refused = screened.reason;
        return lessons;
      }
      const lesson: Lesson = {
        id,
        role: screened.draft.role,
        projectId,
        kinds: screened.draft.kinds,
        rule: screened.draft.rule,
        why: screened.draft.why,
        origin: "run",
        sourceRunId: runId,
        status: "proposed",
        assigned: 0,
        results: [],
        decision: null,
        createdAt: now,
        updatedAt: now,
      };
      return [lesson, ...lessons];
    });
    return refused === null ? { ok: true, id } : { ok: false, reason: refused };
  }

  /** The run's own lead model, or a reviewer when the lead cannot run a read-only turn. */
  private chooseModel(run: TeamRun): { ref: ModelRef; problem: string | null } {
    const entries = this.deps.providers.listEntries();
    const now = Date.parse(this.deps.clock());
    const routing = withoutReserve(buildRoutingContext({ entries, now, options: run.options }));
    const candidates = [run.options.conductor, ...run.options.routing.reviewers];
    const readOnly = candidates.filter((ref) =>
      entries
        .find((entry) => entry.profile.id === ref.profileId)
        ?.capabilities.permissionModes.includes("plan"),
    );
    const ready = readOnly.find(
      (ref) => profileHeadroom(ref.profileId, routing, ref.model) === "available",
    );
    if (ready !== undefined) return { ref: ready, problem: null };
    return {
      ref: run.options.conductor,
      problem:
        readOnly.length === 0
          ? "None of this run's tools has a read-only Plan mode, which learning needs."
          : "This run's tools are at their usage limit. Learn from the run again once it resets.",
    };
  }

  private readRun(runId: string): FoundRun | null {
    const run = this.deps.store.getTeamRun(runId);
    if (run === null) return null;
    const project = this.deps.store.getProject(run.projectId);
    if (project === null) return null;
    const tasks = this.deps.store.listTeamTasks(runId);
    return { run, project, evidence: collectEvidence(run, tasks, project.name) };
  }

  private track(work: Promise<void>): void {
    this.running.add(work);
    void work.finally(() => this.running.delete(work));
  }
}

function toKnown(lesson: Lesson): KnownLesson {
  return {
    role: lesson.role,
    rule: lesson.rule,
    status: lesson.status,
    anyProject: lesson.projectId === null,
  };
}
