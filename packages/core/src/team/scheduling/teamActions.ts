import type { ModelRef } from "../../provider/models.js";
import type { RoutingContext } from "../routing.js";
import type { EscalationCode, TeamRun, TeamTask, TeamTaskStatus } from "../teamModel.js";
import type { ReviewIssue } from "../teamPlan.js";

export interface ReviewSeat {
  ref: ModelRef;
  independent: boolean;
}

/** One decision of the scheduler; the server executes it and records the resulting facts. */
export type TeamAction =
  | {
      type: "mark_task";
      taskId: string;
      status: TeamTaskStatus;
      reason?: string;
      code?: EscalationCode;
    }
  | {
      /** Nobody the task needs has quota before `opensAt`; it is looked at again at `until`. */
      type: "park_task";
      taskId: string;
      profileId: string;
      opensAt: number;
      until: number;
      canStartAnyway: boolean;
    }
  /** The fix of a review goes to another account, because its worker's has no quota. */
  | { type: "hand_over"; taskId: string }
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
      /** Those who start now. */
      reviewers: ReviewSeat[];
      /** The rest of the round's reviewers, who start when a slot or their account is free. */
      waiting?: ReviewSeat[];
      /** No other provider was left, so a reviewer's own provider wrote part of the branch. */
      sharedAuthorship?: true;
    }
  | {
      /** More reviewers for the open round. `waiting` replaces whoever waited until now. */
      type: "seat_reviewers";
      taskId: string;
      reviewers: ReviewSeat[];
      waiting: ReviewSeat[];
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
    /** A round that has just opened is being checked, before its reviewers begin. */
    checkingReview?: boolean;
  };
  routing: RoutingContext;
}
