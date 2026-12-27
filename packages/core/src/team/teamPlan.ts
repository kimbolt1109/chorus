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

const MAX_REPORTED_PROBLEMS = 8;

/**
 * Validates what zod cannot check alone: unique task ids, usable pipeline stages, every `dependsOn`
 * references a known task in the plan, and no dependency cycles. The reason names every problem, so
 * that one correction can fix them all.
 */
export function validateTeamPlan(plan: TeamPlan): TeamPlanValidation {
  const problems = teamPlanProblems(plan);
  if (problems.length === 0) return { ok: true };
  const shown = problems.slice(0, MAX_REPORTED_PROBLEMS);
  const more = problems.length - shown.length;
  return { ok: false, reason: [...shown, ...(more > 0 ? [`${more} more`] : [])].join("; ") };
}

/** Everything that keeps a plan's graph from being run, each problem once. */
export function teamPlanProblems(plan: TeamPlan): string[] {
  const problems = new Set<string>();
  const byId = new Map<string, PlannedTask>();
  for (const task of plan.tasks) {
    if (byId.has(task.id)) problems.add(`duplicate task id "${task.id}"`);
    else byId.set(task.id, task);
  }
  for (const task of plan.tasks) {
    for (const problem of stageProblems(task)) problems.add(problem);
    for (const dep of task.dependsOn) {
      if (dep === task.id) problems.add(`task "${task.id}" depends on itself`);
      else if (!byId.has(dep)) problems.add(`task "${task.id}" depends on unknown task "${dep}"`);
    }
  }
  for (const cycle of dependencyCycles(byId)) problems.add(`dependency cycle: ${cycle}`);
  return [...problems];
}

function stageProblems(task: PlannedTask): string[] {
  if (task.topology !== "pipeline") return [];
  const stages = task.stages ?? [];
  if (stages.length < 2) return [`pipeline task "${task.id}" must define at least 2 stages`];
  const ids = stages.map(({ id }) => id);
  return ids
    .filter((id, index) => ids.indexOf(id) !== index)
    .map((id) => `pipeline task "${task.id}" has duplicate stage id "${id}"`);
}

/** One line for each dependency that closes a circle; a task that names itself is none. */
function dependencyCycles(byId: ReadonlyMap<string, PlannedTask>): string[] {
  const cycles: string[] = [];
  const done = new Set<string>();
  const visit = (id: string, trail: readonly string[]): void => {
    if (trail.includes(id)) {
      cycles.push([...trail.slice(trail.indexOf(id)), id].join(" -> "));
      return;
    }
    if (done.has(id)) return;
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (dep !== id) visit(dep, [...trail, id]);
    }
    done.add(id);
  };
  for (const id of byId.keys()) visit(id, []);
  return cycles;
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
  /** The commit it judged; absent when none was noted, or when nothing had changed. */
  commit: z.string().optional(),
  at: z.string(),
});
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
