import type { HumanQuestion, WorkflowRun } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";

import { emitQuestion, emitRun } from "./automationEvents.js";
import { answerOutput } from "./workflowSteps.js";

export interface HumanQueueDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  clock: () => string;
}

/**
 * The "Needs you" queue. Opening a question parks the run on it and answering it moves the run
 * on, each in one transaction so the run and its question never disagree.
 */
export class HumanQueue {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly clock: () => string;

  constructor(deps: HumanQueueDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.clock = deps.clock;
  }

  open(run: WorkflowRun, question: HumanQuestion): void {
    const now = this.clock();
    this.unitOfWork.run((tx) => {
      const current = tx.getWorkflowRun(run.id);
      if (current === null) return;
      const next: WorkflowRun = {
        ...current,
        status: "awaiting_human",
        updatedAt: now,
        stepStates: current.stepStates.map((state, index) =>
          index === current.stepIndex
            ? {
                ...state,
                status: "awaiting_human",
                questionId: question.id,
                startedAt: state.startedAt ?? now,
              }
            : state,
        ),
      };
      tx.putWorkflowRun(next);
      emitRun(tx, next);
      tx.putHumanQuestion(question);
      emitQuestion(tx, question);
    });
  }

  /** Writes the answer and the run transition; returns false when the run was rejected. */
  answer(answered: HumanQuestion, rejected: boolean): boolean {
    const now = this.clock();
    const output = answerOutput(answered.answer ?? "", answered.reason);
    this.unitOfWork.run((tx) => {
      tx.putHumanQuestion(answered);
      emitQuestion(tx, answered);
      const current = tx.getWorkflowRun(answered.workflowRunId);
      if (current === null) return;
      const next: WorkflowRun = {
        ...current,
        status: rejected ? "cancelled" : "running",
        failure: null,
        stepIndex: rejected ? current.stepIndex : current.stepIndex + 1,
        updatedAt: now,
        stepStates: current.stepStates.map((state, index) => {
          if (index !== current.stepIndex) return state;
          return rejected
            ? { ...state, status: "cancelled", output, endedAt: now }
            : { ...state, status: "completed", output, endedAt: now, failure: null };
        }),
      };
      tx.putWorkflowRun(next);
      emitRun(tx, next);
    });
    return !rejected;
  }

  /** Every question still open for a run, for cancellation. */
  openQuestions(runId: string): HumanQuestion[] {
    return this.store.listHumanQuestions({ workflowRunId: runId, status: "open" });
  }
}
