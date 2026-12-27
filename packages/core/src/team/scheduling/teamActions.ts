import type { ModelRef } from "../../provider/models.js";
import type { RoutingContext } from "../routing.js";
import type { TeamRun, TeamTask, TeamTaskStatus } from "../teamModel.js";
import type { ReviewIssue } from "../teamPlan.js";

/** One decision of the scheduler; the server executes it and records the resulting facts. */
export type TeamAction =
  | { type: "mark_task"; taskId: string; status: TeamTaskStatus; reason?: string }
  | {
      type: "start_worker";
      taskId: string;
      assignee: ModelRef;
      /** `of` counts the workers staffed now, which can be below the plan's n. */
      variant: { index: number; of: number; mode: "attempt" | "proposal" } | null;
      /** There is one slot for all workers of this task: each starts when the one before it ends. */
      oneAtATime?: true;
    }
  | {
      type: "start_pipeline_stage";
      taskId: string;
      stageIndex: number;
      stageId: string;
      assignee: ModelRef;
    }
  | { type: "start_judge"; taskId: string; judge: ModelRef }
  | {
      type: "start_reviews";
      taskId: string;
      round: number;
      reviewers: Array<{ ref: ModelRef; independent: boolean }>;
      /** No other provider was left, so a reviewer's own provider wrote part of the branch. */
      sharedAuthorship?: true;
    }
  | { type: "send_back"; taskId: string; issues: ReviewIssue[] }
  | { type: "merge_task"; taskId: string }
  | { type: "start_integration" }
  | { type: "fail_run"; reason: string };

export interface SchedulerInput {
  run: TeamRun;
  tasks: TeamTask[];
  /**
   * Sessions that may be open for now, when that is less than the run's own limit. It passes, so
   * work waits for it and is never given up because of it.
   */
  slotLimit?: number;
  /** Open sessions by profile id, per role. */
  active: {
    workers: Record<string, number>;
    reviewers: Record<string, number>;
    judges: Record<string, number>;
    merging: boolean;
  };
  routing: RoutingContext;
}
