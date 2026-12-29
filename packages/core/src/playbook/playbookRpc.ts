import { z } from "zod";

import { TaskKindSchema } from "../team/teamPlan.js";
import {
  LESSON_RULE_MAX,
  LESSON_WHY_MAX,
  LessonRoleSchema,
  LessonSchema,
  PlaybookModeSchema,
  ReflectionSchema,
} from "./playbookModel.js";

const lessonId = z.string().min(1);

/** A lesson with its trial worked out, so both apps show the same numbers the engine decides with. */
export const LessonViewSchema = z.object({
  lesson: LessonSchema,
  projectName: z.string().nullable(),
  trial: z.object({
    used: z.object({ passed: z.number(), total: z.number() }),
    heldBack: z.object({ passed: z.number(), total: z.number() }),
    /** Null until both sides have a result. */
    confidence: z.number().nullable(),
    reason: z.string(),
  }),
});
export type LessonView = z.infer<typeof LessonViewSchema>;

export const PlaybookSnapshotSchema = z.object({
  mode: PlaybookModeSchema,
  lessons: z.array(LessonViewSchema),
  reflections: z.array(ReflectionSchema),
  /** The latest finished or waiting run, which "learn from the last run" would look at. */
  latestRunId: z.string().nullable(),
  minPerSide: z.number().int(),
  maxPerSide: z.number().int(),
});
export type PlaybookSnapshot = z.infer<typeof PlaybookSnapshotSchema>;

export const LessonActionSchema = z.enum(["try", "use", "retire", "delete"]);
export type LessonAction = z.infer<typeof LessonActionSchema>;

/** The playbook RPC methods, as [params, result] schema pairs registered by `protocol/rpc.ts`. */
export const PlaybookRpc = {
  "playbook.get": [z.object({}), PlaybookSnapshotSchema],
  /** Writes the user's own lesson, or rewords one. A lesson the user writes is used at once. */
  "playbook.save": [
    z.object({
      lessonId: lessonId.optional(),
      role: LessonRoleSchema,
      projectId: z.string().min(1).nullable(),
      kinds: z.array(TaskKindSchema).default([]),
      rule: z.string().trim().min(1).max(LESSON_RULE_MAX),
      why: z.string().trim().max(LESSON_WHY_MAX).default(""),
    }),
    LessonSchema,
  ],
  "playbook.decide": [
    z.object({ lessonId, action: LessonActionSchema }),
    z.object({ ok: z.literal(true) }),
  ],
  /** Looks at one run now, even when learning did not start by itself. */
  "playbook.reflect": [z.object({ runId: z.string().min(1) }), ReflectionSchema],
} as const;
