import { z } from "zod";

import { ModelRefSchema } from "../provider/models.js";

/** These schemas are the JSON contracts agents must produce. Keep field names short and obvious. */

export const DifficultySchema = z.enum(["easy", "medium", "hard", "hardest"]);
export type Difficulty = z.infer<typeof DifficultySchema>;

export const TaskKindSchema = z.enum(["implement", "research", "test", "docs"]);

/**
 * How a task is staffed:
 * - solo:      one worker, then review.
 * - best_of_n: n workers on different providers attempt it; a judge picks the winner, then review.
 * - debate:    two workers propose approaches (no code), a judge synthesizes, one worker implements.
 * - pipeline:  one worker runs the task's `stages` in order in a single shared worktree, then review.
 */
export const TopologySchema = z.enum(["solo", "best_of_n", "debate", "pipeline"]);
export type Topology = z.infer<typeof TopologySchema>;

export const PipelineStageSchema = z.object({
  /** Short slug, unique within the task's stages. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  title: z.string().min(1).max(120),
  /** Instructions for this stage; receives prior completed stage summaries automatically. */
  brief: z.string().min(1).max(20_000),
  kind: TaskKindSchema,
  difficulty: DifficultySchema,
  /** Optional stage-specific verification criteria. */
  acceptance: z.array(z.string().min(1)).optional(),
});
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const PlannedTaskSchema = z.object({
  /** Short slug, unique in the plan: lowercase letters, digits and dashes. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  title: z.string().min(1).max(120),
  /** Self-contained instructions; the worker sees nothing else from the conductor. */
  brief: z.string().min(1).max(20_000),
  dependsOn: z.array(z.string()),
  /** Files or folders the task is expected to touch; used to avoid parallel conflicts. */
  area: z.array(z.string()),
  kind: TaskKindSchema,
  difficulty: DifficultySchema,
  topology: TopologySchema,
  /** Workers for best_of_n (2-4); ignored otherwise. */
  n: z.number().int().min(2).max(4).optional(),
  /** Ordered stages for `pipeline` topology (2-6 stages); ignored for other topologies. */
  stages: z.array(PipelineStageSchema).min(2).max(6).optional(),
  /** Checkable statements a reviewer verifies. */
  acceptance: z.array(z.string().min(1)).min(1),
});
export type PlannedTask = z.infer<typeof PlannedTaskSchema>;

export const TeamPlanSchema = z.object({
  summary: z.string().min(1),
  tasks: z.array(PlannedTaskSchema).min(1).max(30),
  risks: z.array(z.string()),
});
export type TeamPlan = z.infer<typeof TeamPlanSchema>;

export type TeamPlanValidation = { ok: true } | { ok: false; reason: string };

/**
 * Validates graph invariants zod cannot check alone: unique task ids, every `dependsOn` references
 * a known task in the plan, and no dependency cycles (including self-dependencies).
 */
export function validateTeamPlan(plan: TeamPlan): TeamPlanValidation {
  const byId = new Map<string, PlannedTask>();
  for (const task of plan.tasks) {
    if (byId.has(task.id)) return { ok: false, reason: `duplicate task id "${task.id}"` };
    byId.set(task.id, task);
  }
  for (const task of plan.tasks) {
    if (task.topology === "pipeline") {
      if (task.stages === undefined || task.stages.length < 2) {
        return { ok: false, reason: `pipeline task "${task.id}" must define at least 2 stages` };
      }
      const stageIds = new Set<string>();
      for (const stage of task.stages) {
        if (stageIds.has(stage.id)) {
          return {
            ok: false,
            reason: `pipeline task "${task.id}" has duplicate stage id "${stage.id}"`,
          };
        }
        stageIds.add(stage.id);
      }
    }
    for (const dep of task.dependsOn) {
      if (dep === task.id) return { ok: false, reason: `task "${task.id}" depends on itself` };
      if (!byId.has(dep)) {
        return { ok: false, reason: `task "${task.id}" depends on unknown task "${dep}"` };
      }
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, trail: string[]): string | null => {
    const current = state.get(id);
    if (current === "done") return null;
    if (current === "visiting") {
      const start = trail.indexOf(id);
      return [...trail.slice(start), id].join(" -> ");
    }
    state.set(id, "visiting");
    const task = byId.get(id);
    if (task !== undefined) {
      for (const dep of task.dependsOn) {
        const cycle = visit(dep, [...trail, id]);
        if (cycle !== null) return cycle;
      }
    }
    state.set(id, "done");
    return null;
  };
  for (const task of plan.tasks) {
    const cycle = visit(task.id, []);
    if (cycle !== null) return { ok: false, reason: `dependency cycle: ${cycle}` };
  }
  return { ok: true };
}

/** What a worker returns in its final ```chorus-result block. */
export const TaskResultSchema = z.object({
  summary: z.string().min(1),
  filesChanged: z.array(z.string()),
  checks: z.array(
    z.object({ command: z.string(), passed: z.boolean(), note: z.string().optional() }),
  ),
  openQuestions: z.array(z.string()),
});
export type TaskResult = z.infer<typeof TaskResultSchema>;

export const ReviewIssueSchema = z.object({
  severity: z.enum(["blocker", "major", "minor", "nit"]),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  description: z.string().min(1),
});
export type ReviewIssue = z.infer<typeof ReviewIssueSchema>;

/** What a reviewer returns in its final ```chorus-verdict block (decision, score, summary, issues). */
export const VerdictBlockSchema = z.object({
  decision: z.enum(["pass", "fail"]),
  score: z.number().int().min(0).max(100),
  summary: z.string().min(1),
  issues: z.array(ReviewIssueSchema),
});
export type VerdictBlock = z.infer<typeof VerdictBlockSchema>;

/**
 * What a judge returns in its final ```chorus-judge block. For best_of_n, `winner` is the label of
 * the chosen candidate and `synthesis` lists ideas to graft from the others; for debate, `winner`
 * is the stronger proposal and `synthesis` is the combined approach the implementer must follow.
 */
export const JudgeBlockSchema = z.object({
  winner: z.string().min(1),
  reasons: z.string().min(1),
  synthesis: z.string(),
});
export type JudgeBlock = z.infer<typeof JudgeBlockSchema>;

/** A verdict as stored: the reviewer's block plus who gave it and when. */
export const ReviewVerdictSchema = VerdictBlockSchema.extend({
  id: z.string().min(1),
  taskId: z.string().min(1),
  round: z.number().int().positive(),
  reviewer: ModelRefSchema,
  threadId: z.string().min(1),
  /** Historical verdicts can have used a fallback on the worker's provider. */
  independent: z.boolean(),
  at: z.string(),
});
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
