import { z } from "zod";

import { LessonExposureSchema } from "../playbook/playbookModel.js";
import { ModelRefSchema } from "../provider/models.js";
import { FailureSchema } from "../provider/turnItems.js";
import { TeamRoleSchema } from "../thread/threadModel.js";
import { ChangedFilesSchema } from "./changedFiles.js";
import {
  DifficultySchema,
  PlannedTaskSchema,
  ReviewIssueSchema,
  ReviewVerdictSchema,
  TaskKindSchema,
  TaskResultSchema,
  TeamPlanSchema,
} from "./teamPlan.js";
import { UsageReserveSchema } from "./usageReserve.js";

const isoTime = z.string();

export const PipelineStageRecordSchema = z.object({
  stageId: z.string().min(1),
  title: z.string().min(1),
  threadId: z.string().min(1),
  assignee: ModelRefSchema,
  result: TaskResultSchema,
  completedAt: isoTime,
});
export type PipelineStageRecord = z.infer<typeof PipelineStageRecordSchema>;

export const PipelineProgressSchema = z.object({
  currentStageIndex: z.number().int().nonnegative(),
  completedStages: z.array(PipelineStageRecordSchema),
  /** Reused across stages and across server restart recovery. */
  worktreePath: z.string().nullable(),
  baseRef: z.string().nullable(),
});
export type PipelineProgress = z.infer<typeof PipelineProgressSchema>;

/** Preference lists: the first ref whose profile has quota and a free session slot wins. */
export const RoutingTableSchema = z.object({
  easy: z.array(ModelRefSchema).min(1),
  medium: z.array(ModelRefSchema).min(1),
  hard: z.array(ModelRefSchema).min(1),
  hardest: z.array(ModelRefSchema).min(1),
  reviewers: z.array(ModelRefSchema).min(1),
  judges: z.array(ModelRefSchema).min(1),
  /** Omitted rows use the default list for that difficulty. */
  byKind: z
    .partialRecord(
      TaskKindSchema,
      z.partialRecord(DifficultySchema, z.array(ModelRefSchema).min(1)),
    )
    .optional(),
});
export type RoutingTable = z.infer<typeof RoutingTableSchema>;

export const TeamOptionsSchema = z.object({
  conductor: ModelRefSchema,
  routing: RoutingTableSchema,
  maxParallel: z.number().int().min(1).max(8),
  reviewersPerTask: z.number().int().min(0).max(3),
  maxReviewRounds: z.number().int().min(1).max(5),
  /** A task passes when every verdict is "pass" and the lowest score is at least this. */
  passScore: z.number().int().min(0).max(100),
  requirePlanApproval: z.boolean(),
  requireFinalApproval: z.boolean(),
  /** Overrides the project's check command for this run. */
  checkCommand: z.string().nullable(),
  /** Skip a profile whose busiest quota window is at or above this percent. */
  usageCutoffPercent: z.number().int().min(1).max(100),
  /** Missing, the cutoff above holds for everything. With it, only for work that has begun. */
  usageReserve: UsageReserveSchema.optional().catch(undefined),
  /**
   * Uriel runs the check command on a task before its review, so reviewers see a real result and
   * not the worker's word for it. Missing means yes; it does nothing without a check command.
   */
  checkBeforeReview: z.boolean().optional(),
});
export type TeamOptions = z.infer<typeof TeamOptionsSchema>;

/** Uriel's own run of the check command on a task's worktree, taken before review round `round`. */
export const TaskCheckSchema = z.object({
  command: z.string(),
  passed: z.boolean(),
  tail: z.string(),
  round: z.number().int().positive(),
  /** It failed the way the commit the task branched from already does. */
  alreadyFailing: z.boolean().optional(),
  /** `tail` is not all of the output; absent on older checks, whose length has to tell. */
  cut: z.boolean().optional(),
  /** Where stderr begins in `tail`. */
  stderrStart: z.number().int().positive().optional(),
  /** How long the command ran. */
  durationMs: z.number().nonnegative().optional(),
});
export type TaskCheck = z.infer<typeof TaskCheckSchema>;

/** The same command on a commit a task branched from, so it is not blamed for what was there. */
export const BaseCheckSchema = TaskCheckSchema.pick({
  command: true,
  passed: true,
  tail: true,
  cut: true,
  stderrStart: true,
  durationMs: true,
}).extend({ commit: z.string() });
export type BaseCheck = z.infer<typeof BaseCheckSchema>;

/** What a failed attempt leaves to the retry. */
export const PriorAttemptSchema = z.object({
  reason: z.string(),
  issues: z.array(ReviewIssueSchema),
  check: TaskCheckSchema.optional(),
  /** The branch holding its work and the commit that started from; absent when the retry does too. */
  branch: z.string().optional(),
  baseRef: z.string().optional(),
  /** Some of its work stayed uncommitted in a folder that was kept, so the branch is not all of it. */
  uncommittedLeft: z.boolean().optional(),
  /** The end of what its worker said, and what was still open on that worker's own list. */
  lastWords: z.string().optional(),
  openTodos: z.array(z.string()).optional(),
  /** Its account ran out of quota between two reviews, so the rounds and verdicts so far stand. */
  keepsReview: z.boolean().optional(),
  /** The pipeline stage it left unfinished, whose work so far is committed. */
  stageId: z.string().optional(),
});
export type PriorAttempt = z.infer<typeof PriorAttemptSchema>;

/**
 * Task lifecycle. The engine records facts (a worker submitted, all verdicts of a round arrived);
 * the pure scheduler turns statuses into actions:
 * pending -> ready -> running -> [awaiting_judge -> judging ->] awaiting_review -> in_review
 * -> reviewed -> (passed -> merging -> merged) | (running again with feedback) | escalated.
 */
export const TeamTaskStatusSchema = z.enum([
  "pending", // waiting on dependencies
  "ready", // dependencies merged, waiting for a free slot
  "running", // worker(s) working, including after review feedback
  "awaiting_judge", // best_of_n / debate: every variant finished
  "judging",
  "awaiting_review", // the chosen result is ready for reviewers
  "in_review", // reviewers working on round `reviewRound`
  "reviewed", // every verdict of the round is in; scheduler decides
  "passed",
  "merging",
  "merged",
  "failed",
  "escalated", // needs the user
  "skipped",
  "cancelled",
]);
export type TeamTaskStatus = z.infer<typeof TeamTaskStatusSchema>;

/** The reviewers of the round under way. One without a seat yet waits for a slot or its account. */
export const ReviewPanelSchema = z.object({
  round: z.number().int().positive(),
  seats: z.array(
    z.object({
      ref: ModelRefSchema,
      independent: z.boolean(),
      seated: z.boolean(),
      /** Its account ran out of quota during the review, so the round is not closed without it. */
      isOwed: z.boolean().optional(),
    }),
  ),
});
export type ReviewPanel = z.infer<typeof ReviewPanelSchema>;

/** The account whose provider does not answer, and when it is tried again. */
export const ProviderOutageSchema = z.object({ profileId: z.string(), nextTryAt: isoTime });

/** A task that waits by itself until an account has quota again. */
export const ParkedSchema = z.object({
  /** When it is looked at again. */
  until: isoTime,
  /** When the account opens, as far as is known. */
  opensAt: isoTime,
  /** The account it waits for. */
  profileId: z.string(),
  /** Only the run's own cutoff is in the way, so the owner may have the account used anyway. */
  canStartAnyway: z.boolean(),
});
export type Parked = z.infer<typeof ParkedSchema>;

/** Why a task needs the owner, for a program to read; `escalation` says it in words. */
export const EscalationCodeSchema = z.enum(["no_quota"]);
export type EscalationCode = z.infer<typeof EscalationCodeSchema>;

export const TeamTaskSchema = z.object({
  /** Decides the order the judge read the candidates in. */
  judgeSeed: z.string().optional(),
  /** The accounts that wrote the candidates now waiting for a judge. */
  candidateProfileIds: z.array(z.string()).optional(),
  /** The accounts whose agents changed the task's branch; none of their providers reviews it while
   * another can. It outlasts a retry that keeps the branch. */
  branchAuthors: z.array(z.string()).optional(),
  runId: z.string().min(1),
  id: z.string().min(1),
  planned: PlannedTaskSchema,
  status: TeamTaskStatusSchema,
  assignee: ModelRefSchema.nullable(),
  /** Worker threads (several for best_of_n / debate); the winner is `activeThreadId`. */
  workerThreadIds: z.array(z.string()),
  activeThreadId: z.string().nullable(),
  branch: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  /** How often in a row Uriel stopped during a turn of this task; absent once it came further. */
  restarts: z.number().int().nonnegative().optional(),
  /** The last review round the task had reached when one of `restarts` cut it off. */
  cutOffRound: z.number().int().nonnegative().optional(),
  reviewRound: z.number().int().nonnegative(),
  result: TaskResultSchema.nullable(),
  verdicts: z.array(ReviewVerdictSchema),
  /** Why the task needs the user, shown on the gate card. */
  escalation: z.string().nullable(),
  escalationCode: EscalationCodeSchema.optional().catch(undefined),
  /** Progress of a `pipeline` task; optional so rows saved by older builds decode cleanly. */
  pipeline: PipelineProgressSchema.optional(),
  /** One check per review round, oldest first; absent when none ran. */
  checks: z.array(TaskCheckSchema).optional(),
  /** Which playbook lessons each worker thread got; absent when there were none. */
  lessons: z.array(LessonExposureSchema).optional(),
  /** The commit the last review round judged; the merge takes it rather than the branch tip. */
  reviewedCommit: z.string().optional(),
  /** The files git saw changed when the last review round began. */
  changed: ChangedFilesSchema.optional(),
  /** The task folder holds settings no agent should load, so a retry starts over in a new one. */
  freshRetry: z.boolean().optional(),
  /** The task folder holds what a check left there, so a retry commits nothing of it. */
  checkLeft: z.boolean().optional(),
  /** Set by a retry, for the worker it starts. */
  priorAttempt: PriorAttemptSchema.optional(),
  /** A resolver could not merge the branch, so a retry starts a new one. */
  unmergeable: z.boolean().optional(),
  /** The last round lost a reviewer and nothing else, so a retry asks only for the missing ones. */
  reviewGap: z.boolean().optional(),
  /** The work is done and only its merge was cut short, so a retry just merges it again. */
  mergeGap: z.boolean().optional(),
  /** Present while a round is under way. */
  reviewPanel: ReviewPanelSchema.optional(),
  /** Present while an agent of the task waits for a provider that does not answer. */
  outage: ProviderOutageSchema.optional(),
  /** Present while the task waits for quota. It holds no session then, and no files. */
  parked: ParkedSchema.optional(),
  /** How often in a row it waited for quota without a turn that got anywhere. */
  parkCount: z.number().int().nonnegative().optional(),
  /** The owner wants it done although the run's own cutoff is reached. */
  isPastCutoff: z.boolean().optional(),
  /** The session that a usage limit cut off; the same account goes on in it. */
  cutOffThreadId: z.string().optional(),
  /** What the judge of a debate decided. Its presence means that one worker is to carry it out. */
  approach: z.string().optional(),
  updatedAt: isoTime,
});
export type TeamTask = z.infer<typeof TeamTaskSchema>;

export const TeamMessageSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  from: z.object({
    role: z.union([TeamRoleSchema, z.literal("user"), z.literal("system")]),
    label: z.string(),
    threadId: z.string().nullable(),
  }),
  /** "all" = whole team; otherwise a thread id, or "user" for messages that need the person. */
  to: z.string().min(1),
  text: z.string().min(1).max(20_000),
  at: isoTime,
  /**
   * Set, empty at first, on what the owner tells the agents: the threads it has been given to.
   * Absent on everything else, what the owner says to a gate included.
   */
  deliveredTo: z.array(z.string()).optional(),
});
export type TeamMessage = z.infer<typeof TeamMessageSchema>;

/** A merge after which the check of the run failed, or failed in another way. */
export const MergeBlameSchema = z.object({
  /** Planned id of the task that was merged. */
  taskId: z.string(),
  /** The integration commit before the merge, and the one it made. */
  from: z.string(),
  commit: z.string(),
  /** What is known of the check before the merge, in words. */
  news: z.string(),
});
export type MergeBlame = z.infer<typeof MergeBlameSchema>;

/** Agent settings that folders of a run were given when git made them; never what is in the files. */
export const GivenSettingsSchema = z.object({
  /** Names of the folders that got exactly these. */
  folders: z.array(z.string()),
  /** A digest of each file, by its path in the folder. */
  files: z.record(z.string(), z.string()),
});
export type GivenSettings = z.infer<typeof GivenSettingsSchema>;

export const TeamRunStatusSchema = z.enum([
  "planning",
  "awaiting_plan_approval",
  "running",
  "integrating",
  "awaiting_final_approval",
  "completed",
  "failed",
  "cancelled",
]);
export type TeamRunStatus = z.infer<typeof TeamRunStatusSchema>;

export const TeamFinishActionSchema = z.enum(["merge", "pull_request", "keep_branch"]);
export const TeamFinishResultSchema = z.object({
  commit: z.string().nullable(),
  url: z.string().nullable(),
});

export const TeamRunSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  goal: z.string().min(1),
  status: TeamRunStatusSchema,
  options: TeamOptionsSchema,
  plan: TeamPlanSchema.nullable(),
  /** Feedback the user gave when rejecting a plan or the final result; fed to the conductor. */
  feedback: z.array(z.string()),
  conductorThreadId: z.string().nullable(),
  /** Commit the run branched from. */
  baseRef: z.string().nullable(),
  baseBranch: z.string().nullable(),
  /** One per commit and command, taken when a check on work from that commit first fails. */
  baseChecks: z.array(BaseCheckSchema).optional(),
  integrationBranch: z.string().nullable(),
  /** Conductor's final summary for the approval gate. */
  summary: z.string().nullable(),
  /**
   * The integration commit a resolver or fixer started from. Cleared once its change is examined;
   * found set, what the turn left is thrown away.
   */
  unexaminedFrom: z.string().optional(),
  /** The merges that broke the check since it last passed, oldest first. */
  checkBrokenBy: z.array(MergeBlameSchema).optional(),
  /**
   * The agent settings that were in folders of the run as soon as git had made them, as a hook of the
   * project's own puts them there. Whatever else is in such a file was written by somebody since.
   * The server keeps this to itself: it is not on a run that clients are sent.
   */
  givenSettings: z.array(GivenSettingsSchema).optional(),
  /** Why this run's result waits for the owner even when it asks for no final approval. */
  heldForOwner: z.array(z.string()).optional(),
  /** Recorded after the user chooses how to finish. Optional for runs saved by older builds. */
  finalization: TeamFinishResultSchema.extend({ action: TeamFinishActionSchema }).optional(),
  failure: FailureSchema.nullable(),
  /** What the run was doing when it failed, so that it can be resumed there. */
  failedWhile: TeamRunStatusSchema.optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type TeamRun = z.infer<typeof TeamRunSchema>;
