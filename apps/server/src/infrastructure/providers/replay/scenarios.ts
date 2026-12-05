import { FailureSchema, ValidationError } from "@chorus/core";
import { z } from "zod";

const TOOL_KINDS = ["read", "search", "fetch", "web_search", "mcp", "other"] as const;
const TODO_STATUSES = ["pending", "in_progress", "completed"] as const;

const TextStepSchema = z.object({ type: z.literal("text"), text: z.string() });
const ReasoningStepSchema = z.object({ type: z.literal("reasoning"), text: z.string() });
const CommandStepSchema = z.object({
  type: z.literal("command"),
  command: z.string().min(1),
  output: z.string(),
  exitCode: z.number().int(),
  needsApproval: z.boolean().optional(),
});
const FileChangeStepSchema = z.object({
  type: z.literal("file_change"),
  path: z.string().min(1),
  content: z.string(),
  needsApproval: z.boolean().optional(),
});
const ToolCallStepSchema = z.object({
  type: z.literal("tool_call"),
  kind: z.enum(TOOL_KINDS),
  title: z.string().min(1),
});
const TodoStepSchema = z.object({
  type: z.literal("todo"),
  items: z.array(z.object({ text: z.string().min(1), status: z.enum(TODO_STATUSES) })),
});
const QuestionStepSchema = z.object({
  type: z.literal("question"),
  title: z.string().min(1),
  questions: z
    .array(
      z.object({
        id: z.string().min(1),
        prompt: z.string().min(1),
        choices: z.array(z.string()),
        multiSelect: z.boolean(),
        allowFreeText: z.boolean(),
      }),
    )
    .min(1),
});
const SubagentStepSchema = z.object({
  type: z.literal("subagent"),
  name: z.string().min(1),
  description: z.string(),
  text: z.string(),
});
const DelayStepSchema = z.object({ type: z.literal("delay"), ms: z.number().int().nonnegative() });
const FailStepSchema = z.object({ type: z.literal("fail"), failure: FailureSchema });
const UsageLimitStepSchema = z.object({
  type: z.literal("usage_limit"),
  resetsAt: z.iso.datetime(),
});

export const ReplayStepSchema = z.discriminatedUnion("type", [
  TextStepSchema,
  ReasoningStepSchema,
  CommandStepSchema,
  FileChangeStepSchema,
  ToolCallStepSchema,
  TodoStepSchema,
  QuestionStepSchema,
  SubagentStepSchema,
  DelayStepSchema,
  FailStepSchema,
  UsageLimitStepSchema,
]);
export type ReplayStep = z.infer<typeof ReplayStepSchema>;

/** Case-insensitive, so the same pattern works for typed and pasted input. */
export function compileScenarioMatch(pattern: string): RegExp {
  return new RegExp(pattern, "i");
}

function isValidPattern(pattern: string): boolean {
  try {
    compileScenarioMatch(pattern);
    return true;
  } catch {
    return false;
  }
}

export const ReplayScenarioSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  match: z
    .string()
    .min(1)
    .refine(isValidPattern, { message: "match must be a valid regular expression" }),
  steps: z.array(ReplayStepSchema),
});
export type ReplayScenario = z.infer<typeof ReplayScenarioSchema>;

/** Validates scenarios passed in by a test or the composition root; throws ValidationError. */
export function parseScenarios(input: unknown): ReplayScenario[] {
  const parsed = z.array(ReplayScenarioSchema).safeParse(input);
  if (!parsed.success) {
    const reasons = parsed.error.issues.map((issue) => {
      const path = issue.path.map(String).join(".");
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    });
    throw new ValidationError(`invalid replay scenarios: ${reasons.join("; ")}`);
  }
  const ids = new Set<string>();
  for (const scenario of parsed.data) {
    if (ids.has(scenario.id)) {
      throw new ValidationError(`duplicate replay scenario id "${scenario.id}"`);
    }
    ids.add(scenario.id);
  }
  return parsed.data;
}

/** What a scenario needs to know about the turn it plays: the user's text and the current time. */
export interface ScenarioInput {
  readonly text: string;
  /** ISO-8601 time from the adapter clock. */
  readonly now: string;
}

/** Static steps, or steps derived from the turn input (team replies quote the goal and task id). */
export type ScenarioSteps = readonly ReplayStep[] | ((input: ScenarioInput) => ReplayStep[]);

/** What the matcher works with: custom scenarios and built-ins share this shape. */
export interface ScenarioEntry {
  readonly id: string;
  readonly title: string;
  readonly match: string;
  readonly steps: ScenarioSteps;
}
