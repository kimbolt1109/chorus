import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";
import { TaskKindSchema } from "../team/teamPlan.js";

/**
 * The playbook is what Uriel learned from its own team runs: short lessons added to an agent's
 * prompt. The model never changes; only the text around it does. Reviewers, judges, check commands,
 * pass scores and approval gates are not in here on purpose: whatever measures a lesson must stay
 * out of the lesson's reach.
 */
export const LessonRoleSchema = z.enum(["planner", "builder"]);
export type LessonRole = z.infer<typeof LessonRoleSchema>;

/**
 * - proposed: written down, reaches no agent.
 * - trial:    half of the matching tasks get it, half do not, and the results are compared.
 * - in_use:   every matching task gets it.
 * - retired:  reaches no agent; kept so the same idea is not proposed again.
 */
export const LessonStatusSchema = z.enum(["proposed", "trial", "in_use", "retired"]);
export type LessonStatus = z.infer<typeof LessonStatusSchema>;

export const LESSON_RULE_MAX = 240;
export const LESSON_WHY_MAX = 400;

/** One task's outcome for a lesson on trial. `key` names the task, so a task counts once. */
export const TrialResultSchema = z.object({
  key: z.string().min(1),
  used: z.boolean(),
  passed: z.boolean(),
  at: z.string(),
});
export type TrialResult = z.infer<typeof TrialResultSchema>;

export const LessonDecisionSchema = z.object({
  by: z.enum(["user", "evidence"]),
  reason: z.string().min(1),
  at: z.string(),
});
export type LessonDecision = z.infer<typeof LessonDecisionSchema>;

export const LessonSchema = z.object({
  id: z.string().min(1),
  role: LessonRoleSchema,
  /** The project it applies to, or null for every project. */
  projectId: z.string().min(1).nullable(),
  /** Task kinds it applies to; empty means all of them. */
  kinds: z.array(TaskKindSchema),
  rule: z.string().min(1).max(LESSON_RULE_MAX),
  why: z.string().max(LESSON_WHY_MAX),
  origin: z.enum(["run", "user"]),
  /** The team run it came from; null when the user wrote it. */
  sourceRunId: z.string().min(1).nullable(),
  status: LessonStatusSchema,
  /** How many solo tasks were assigned a side so far; drives the balanced coin flip. */
  assigned: z.number().int().nonnegative(),
  results: z.array(TrialResultSchema),
  decision: LessonDecisionSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Lesson = z.infer<typeof LessonSchema>;

/** Which lessons one worker thread got, and which lessons on trial were kept from it. */
export const LessonExposureSchema = z.object({
  threadId: z.string().min(1),
  used: z.array(z.string()),
  heldBack: z.array(z.string()),
});
export type LessonExposure = z.infer<typeof LessonExposureSchema>;

/** One read-only turn that looked at a finished run and proposed lessons, or nothing. */
export const ReflectionSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  projectId: z.string().min(1),
  goal: z.string(),
  model: ModelRefSchema,
  status: z.enum(["running", "done", "failed"]),
  /** What it found, why it proposed nothing, or why it failed. */
  note: z.string(),
  lessonIds: z.array(z.string()),
  /** Identifies the evidence, so the same evidence is never paid for twice. */
  evidenceKey: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  at: z.string(),
});
export type Reflection = z.infer<typeof ReflectionSchema>;

/**
 * - off:     agents get no lessons and nothing new is learned.
 * - suggest: a troubled run proposes lessons; each one waits for the user.
 * - auto:    lessons for one project start their trial alone. Lessons for every project, and lessons
 *            for the planner, still wait for the user.
 */
export const PlaybookModeSchema = z.enum(["off", "suggest", "auto"]);
export type PlaybookMode = z.infer<typeof PlaybookModeSchema>;

const LessonDraftSchema = z.object({
  role: LessonRoleSchema,
  rule: z.string().min(1),
  why: z.string().min(1),
  kinds: z.array(TaskKindSchema).default([]),
});
export type LessonDraft = z.infer<typeof LessonDraftSchema>;

/**
 * What a reflection returns in its final ```chorus-lessons block. Two slots, not a list: one lesson
 * that would hold in any project and one that is about this project, each of them optional.
 */
export const LessonsBlockSchema = z.object({
  anyProject: LessonDraftSchema.nullable(),
  thisProject: LessonDraftSchema.nullable(),
  note: z.string().min(1),
});
export type LessonsBlock = z.infer<typeof LessonsBlockSchema>;
