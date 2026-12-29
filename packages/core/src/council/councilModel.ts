import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";

const isoTime = z.string();

/**
 * Four council formats:
 * - quick_poll: parallel independent answers + chair agreement summary
 * - council: independent answers -> anonymous cross-check -> chair decision
 * - debate: two opposing lenses over two rounds -> chair decision
 * - fugu: Sakana Fugu-inspired multi-agent synthesis (decompose -> parallel voices
 *         -> blind cross-check -> verifier loop -> chair unified decision)
 */
export const CouncilFormatSchema = z.enum(["quick_poll", "council", "debate", "fugu"]);
export type CouncilFormat = z.infer<typeof CouncilFormatSchema>;

export const CouncilStatusSchema = z.enum([
  "decomposing",
  "answering",
  "cross_checking",
  "verifying",
  "deciding",
  "decided",
  "failed",
  "cancelled",
]);
export type CouncilStatus = z.infer<typeof CouncilStatusSchema>;

export const ConfidenceSchema = z.enum(["low", "medium", "high"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const CouncilPlanBlockSchema = z.object({
  summary: z.string().min(1),
  subproblems: z.array(z.string().min(1)).min(1),
  acceptanceChecks: z.array(z.string().min(1)).default([]),
  suggestedLenses: z.array(z.string().min(1)).default([]),
});
export type CouncilPlanBlock = z.infer<typeof CouncilPlanBlockSchema>;

export const CouncilAnswerBlockSchema = z.object({
  position: z.string().min(1),
  confidence: ConfidenceSchema,
  keyPoints: z.array(z.string().min(1)).default([]),
});
export type CouncilAnswerBlock = z.infer<typeof CouncilAnswerBlockSchema>;

export const CouncilCritiqueNoteSchema = z.object({
  label: z.string().min(1),
  strongest: z.string().min(1),
  problems: z.array(z.string()).default([]),
});
export type CouncilCritiqueNote = z.infer<typeof CouncilCritiqueNoteSchema>;

export const CouncilCritiqueBlockSchema = z.object({
  /** Labels of the OTHER answers, ranked best first. Never contains the voice's own label. */
  ranking: z.array(z.string().min(1)),
  notes: z.array(CouncilCritiqueNoteSchema).default([]),
  changedPosition: z.boolean(),
  revisedPosition: z.string().nullable().default(null),
});
export type CouncilCritiqueBlock = z.infer<typeof CouncilCritiqueBlockSchema>;

export const VerificationCheckResultSchema = z.object({
  check: z.string().min(1),
  met: z.boolean(),
  evidence: z.string().min(1),
});
export type VerificationCheckResult = z.infer<typeof VerificationCheckResultSchema>;

export const CouncilVerificationBlockSchema = z.object({
  passed: z.boolean(),
  winningLabel: z.string().min(1).nullable().default(null),
  score: z.number().int().min(0).max(100),
  checks: z.array(VerificationCheckResultSchema).default([]),
  requiredFixes: z.array(z.string()).default([]),
});
export type CouncilVerificationBlock = z.infer<typeof CouncilVerificationBlockSchema>;

export const CouncilDecisionBlockSchema = z.object({
  recommendation: z.string().min(1),
  reasons: z.array(z.string().min(1)).default([]),
  agreement: z.enum(["unanimous", "majority", "split"]),
  dissent: z.array(z.object({ label: z.string().min(1), point: z.string().min(1) })).default([]),
  confidence: ConfidenceSchema,
  openQuestions: z.array(z.string()).default([]),
  nextSteps: z.array(z.string()).default([]),
});
export type CouncilDecisionBlock = z.infer<typeof CouncilDecisionBlockSchema>;

export const CouncilSeatRoleSchema = z.enum(["voice", "chair", "thinker", "verifier"]);
export type CouncilSeatRole = z.infer<typeof CouncilSeatRoleSchema>;

export const CouncilSeatStatusSchema = z.enum(["pending", "working", "done", "absent", "failed"]);
export type CouncilSeatStatus = z.infer<typeof CouncilSeatStatusSchema>;

export const CouncilSeatSchema = z.object({
  seatId: z.string().min(1),
  /** Anonymous label shown during cross-check ("A", "B", "C", ...). */
  label: z.string().min(1),
  role: CouncilSeatRoleSchema,
  model: ModelRefSchema,
  lens: z.string().nullable().default(null),
  threadId: z.string().nullable().default(null),
  status: CouncilSeatStatusSchema,
  absentReason: z.string().nullable().default(null),
});
export type CouncilSeat = z.infer<typeof CouncilSeatSchema>;

export const CouncilAnswerRecordSchema = z.object({
  seatId: z.string().min(1),
  label: z.string().min(1),
  round: z.number().int().positive(),
  rawText: z.string(),
  block: CouncilAnswerBlockSchema,
  at: isoTime,
});
export type CouncilAnswerRecord = z.infer<typeof CouncilAnswerRecordSchema>;

export const CouncilCritiqueRecordSchema = z.object({
  seatId: z.string().min(1),
  label: z.string().min(1),
  round: z.number().int().positive(),
  rawText: z.string(),
  block: CouncilCritiqueBlockSchema,
  at: isoTime,
});
export type CouncilCritiqueRecord = z.infer<typeof CouncilCritiqueRecordSchema>;

export const CouncilVerificationRecordSchema = z.object({
  seatId: z.string().min(1),
  round: z.number().int().positive(),
  rawText: z.string(),
  block: CouncilVerificationBlockSchema,
  at: isoTime,
});
export type CouncilVerificationRecord = z.infer<typeof CouncilVerificationRecordSchema>;

export const CouncilDecisionRecordSchema = z.object({
  seatId: z.string().min(1),
  round: z.number().int().positive(),
  rawText: z.string(),
  block: CouncilDecisionBlockSchema,
  /** True when the original chair failed and the highest-ranked voice stepped in. */
  fallbackChair: z.boolean().default(false),
  at: isoTime,
});
export type CouncilDecisionRecord = z.infer<typeof CouncilDecisionRecordSchema>;

/** Tokens the council's turns reported, added up over every round. */
export const CouncilUsageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
});
export type CouncilUsage = z.infer<typeof CouncilUsageSchema>;

export const CouncilSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1).nullable(),
  groupId: z.string().min(1).nullable().default(null),
  question: z.string().min(1),
  context: z.string().nullable().default(null),
  format: CouncilFormatSchema,
  status: CouncilStatusSchema,
  round: z.number().int().positive().default(1),
  maxVerificationRounds: z.number().int().min(1).max(4).default(2),
  seats: z.array(CouncilSeatSchema),
  plan: CouncilPlanBlockSchema.nullable().default(null),
  answers: z.array(CouncilAnswerRecordSchema).default([]),
  critiques: z.array(CouncilCritiqueRecordSchema).default([]),
  verifications: z.array(CouncilVerificationRecordSchema).default([]),
  decision: CouncilDecisionRecordSchema.nullable().default(null),
  error: z.string().nullable().default(null),
  /** Absent until a turn reports tokens, and on councils stored before they were kept. */
  usage: CouncilUsageSchema.optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
});
export type Council = z.infer<typeof CouncilSchema>;

export const CouncilEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("council.created"), council: CouncilSchema }),
  z.object({
    type: z.literal("council.status"),
    status: CouncilStatusSchema,
    round: z.number().int().positive().optional(),
    error: z.string().nullable().optional(),
    at: isoTime,
  }),
  z.object({
    type: z.literal("council.seat.updated"),
    seatId: z.string().min(1),
    status: CouncilSeatStatusSchema,
    threadId: z.string().nullable().optional(),
    absentReason: z.string().nullable().optional(),
    at: isoTime,
  }),
  z.object({ type: z.literal("council.plan.recorded"), plan: CouncilPlanBlockSchema, at: isoTime }),
  z.object({ type: z.literal("council.answer.recorded"), answer: CouncilAnswerRecordSchema }),
  z.object({ type: z.literal("council.critique.recorded"), critique: CouncilCritiqueRecordSchema }),
  z.object({
    type: z.literal("council.verification.recorded"),
    verification: CouncilVerificationRecordSchema,
  }),
  z.object({ type: z.literal("council.decision.recorded"), decision: CouncilDecisionRecordSchema }),
  z.object({
    type: z.literal("council.usage.recorded"),
    ...CouncilUsageSchema.shape,
    at: isoTime,
  }),
  z.object({
    type: z.literal("council.followup.started"),
    question: z.string().min(1),
    round: z.number().int().positive(),
    at: isoTime,
  }),
]);
export type CouncilEvent = z.infer<typeof CouncilEventSchema>;

export const CouncilSnapshotSchema = z.object({
  council: CouncilSchema,
});
export type CouncilSnapshot = z.infer<typeof CouncilSnapshotSchema>;
