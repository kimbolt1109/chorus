import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";

/**
 * GrokBot-inspired 4-layer orchestration model for Uriel:
 *  1. chief      - Chief-of-Staff: goal intake, DAG planning, routing, budgets, HITL gates
 *  2. specialist - Domain workers with explicit roles and strict write-boundaries
 *  3. runtime    - Isolated execution harnesses (worktrees, checkpoints, PTYs, sandboxes)
 *  4. connector  - TUI / ACP / CLI / MCP bridges (Claude, Codex, OpenCode, Qwen, Hermes, TUI)
 */

export const OrchestrationLayerSchema = z.enum(["chief", "specialist", "runtime", "connector"]);
export type OrchestrationLayer = z.infer<typeof OrchestrationLayerSchema>;

export const SpecialistRoleSchema = z.enum([
  "chief",
  "thinker",
  "coder",
  "verifier",
  "debugger",
  "voice",
  "chair",
]);
export type SpecialistRole = z.infer<typeof SpecialistRoleSchema>;

export const WriteBoundaryModeSchema = z.enum(["read_only", "scoped_files", "isolated_worktree"]);
export type WriteBoundaryMode = z.infer<typeof WriteBoundaryModeSchema>;

/** Strict file-ownership boundary enforced per specialist task so parallel agents never collide. */
export const WriteBoundarySchema = z.object({
  mode: WriteBoundaryModeSchema,
  /** Repo-relative glob/prefix paths this specialist may modify (empty when read_only). */
  allowedPaths: z.array(z.string().min(1)).default([]),
  /** Repo-relative prefixes explicitly off-limits even inside an isolated worktree. */
  forbiddenPaths: z.array(z.string().min(1)).default([]),
});
export type WriteBoundary = z.infer<typeof WriteBoundarySchema>;

export const HandoffBudgetSchema = z.object({
  maxTurns: z.number().int().positive().nullable().default(null),
  maxMinutes: z.number().int().positive().nullable().default(null),
  requireHumanApprovalOnRisk: z.boolean().default(true),
});
export type HandoffBudget = z.infer<typeof HandoffBudgetSchema>;

/** Typed contract passed between orchestration layers instead of unstructured chat text. */
export const TypedHandoffSchema = z.object({
  id: z.string().min(1),
  fromLayer: OrchestrationLayerSchema,
  toLayer: OrchestrationLayerSchema,
  fromRole: SpecialistRoleSchema,
  toRole: SpecialistRoleSchema,
  assignee: ModelRefSchema.nullable().default(null),
  objective: z.string().min(1),
  writeBoundary: WriteBoundarySchema,
  contextFiles: z.array(z.string()).default([]),
  acceptanceChecks: z.array(z.string()).default([]),
  budget: HandoffBudgetSchema.default({
    maxTurns: null,
    maxMinutes: null,
    requireHumanApprovalOnRisk: true,
  }),
  createdAt: z.string(),
});
export type TypedHandoff = z.infer<typeof TypedHandoffSchema>;

export const LayerStatusSchema = z.object({
  layer: OrchestrationLayerSchema,
  label: z.string(),
  healthy: z.boolean(),
  activeCount: z.number().int().nonnegative(),
  detail: z.string(),
});
export type LayerStatus = z.infer<typeof LayerStatusSchema>;

export const BoundaryViolationSchema = z.object({
  path: z.string(),
  reason: z.enum(["read_only", "forbidden", "outside_scope"]),
});
export type BoundaryViolation = z.infer<typeof BoundaryViolationSchema>;

/** A handoff that finished, with every path its specialist touched outside the write boundary. */
export const CompletedHandoffSchema = z.object({
  handoff: TypedHandoffSchema,
  /** ISO-8601. */
  completedAt: z.string(),
  /** Empty means the specialist stayed inside its boundary. */
  violations: z.array(BoundaryViolationSchema),
});
export type CompletedHandoff = z.infer<typeof CompletedHandoffSchema>;

export const OrchestrationTopologySnapshotSchema = z.object({
  /** False when the user turned GrokBot off in Settings; absent means on. */
  enabled: z.boolean().optional(),
  layers: z.array(LayerStatusSchema),
  activeHandoffs: z.array(TypedHandoffSchema),
  /** The latest finished handoffs, newest first. */
  recentHandoffs: z.array(CompletedHandoffSchema).optional(),
  connectedConnectors: z.array(
    z.object({
      profileId: z.string(),
      label: z.string(),
      kind: z.string(),
      sprite: z.string(),
      connected: z.boolean(),
      readOnlyCapable: z.boolean(),
    }),
  ),
});
export type OrchestrationTopologySnapshot = z.infer<typeof OrchestrationTopologySnapshotSchema>;

function normalizeRepoPath(raw: string): string {
  return raw
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function matchesPrefix(target: string, pattern: string): boolean {
  const normTarget = normalizeRepoPath(target).toLowerCase();
  const normPattern = normalizeRepoPath(pattern)
    .replace(/\/\*\*$/, "")
    .replace(/\/\*$/, "")
    .toLowerCase();
  if (normPattern === "" || normPattern === "*") return true;
  return normTarget === normPattern || normTarget.startsWith(`${normPattern}/`);
}

/**
 * Pure policy check verifying whether a list of modified paths stays inside a specialist's
 * declared WriteBoundary. Returns all violations (empty array = clean).
 */
export function evaluateWriteBoundary(
  boundary: WriteBoundary,
  touchedPaths: readonly string[],
): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];

  for (const rawPath of touchedPaths) {
    const path = normalizeRepoPath(rawPath);
    if (path === "") continue;

    if (boundary.mode === "read_only") {
      violations.push({ path, reason: "read_only" });
      continue;
    }

    if (boundary.forbiddenPaths.some((rule) => matchesPrefix(path, rule))) {
      violations.push({ path, reason: "forbidden" });
      continue;
    }

    if (
      boundary.mode === "scoped_files" &&
      boundary.allowedPaths.length > 0 &&
      !boundary.allowedPaths.some((rule) => matchesPrefix(path, rule))
    ) {
      violations.push({ path, reason: "outside_scope" });
    }
  }

  return violations;
}

/** Per-model reliability metrics derived from historical review verdicts and council runs. */
export const ModelScorecardEntrySchema = z.object({
  profileId: z.string().min(1),
  model: z.string().min(1),
  tasksCompleted: z.number().int().nonnegative(),
  firstPassCount: z.number().int().nonnegative(),
  firstPassRate: z.number().min(0).max(1),
  averageScore: z.number().min(0).max(100),
  totalTurns: z.number().int().nonnegative(),
});
export type ModelScorecardEntry = z.infer<typeof ModelScorecardEntrySchema>;

export interface ScorecardSample {
  readonly profileId: string;
  readonly model: string;
  readonly passedFirstTry: boolean;
  readonly score: number;
  readonly turns: number;
}

/** Aggregates historical task outcomes into a ranked scorecard for Chief-of-Staff routing. */
export function computeModelScorecard(samples: readonly ScorecardSample[]): ModelScorecardEntry[] {
  const grouped = new Map<
    string,
    {
      profileId: string;
      model: string;
      tasks: number;
      firstPass: number;
      scoreSum: number;
      turns: number;
    }
  >();

  for (const sample of samples) {
    const key = `${sample.profileId}\u0000${sample.model}`;
    const entry = grouped.get(key) ?? {
      profileId: sample.profileId,
      model: sample.model,
      tasks: 0,
      firstPass: 0,
      scoreSum: 0,
      turns: 0,
    };
    entry.tasks += 1;
    if (sample.passedFirstTry) entry.firstPass += 1;
    entry.scoreSum += Math.max(0, Math.min(100, sample.score));
    entry.turns += Math.max(0, Math.round(sample.turns));
    grouped.set(key, entry);
  }

  return [...grouped.values()]
    .map((entry) => ({
      profileId: entry.profileId,
      model: entry.model,
      tasksCompleted: entry.tasks,
      firstPassCount: entry.firstPass,
      firstPassRate: entry.tasks === 0 ? 0 : entry.firstPass / entry.tasks,
      averageScore: entry.tasks === 0 ? 0 : Math.round((entry.scoreSum / entry.tasks) * 10) / 10,
      totalTurns: entry.turns,
    }))
    .sort(
      (a, b) =>
        b.averageScore - a.averageScore ||
        b.firstPassRate - a.firstPassRate ||
        b.tasksCompleted - a.tasksCompleted ||
        a.model.localeCompare(b.model),
    );
}
