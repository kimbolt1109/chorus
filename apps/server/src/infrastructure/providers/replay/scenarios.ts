import { FailureSchema, ValidationError } from "@chorus/core";
import { z } from "zod";

const TOOL_KINDS = ["read", "search", "fetch", "web_search", "mcp", "other"] as const;
const TODO_STATUSES = ["pending", "in_progress", "completed"] as const;

const TextStepSchema = z.object({ type: z.literal("text"), text: z.string() });
const ReasoningStepSchema = z.object({ type: z.literal("reasoning"), text: z.string() });

const NEEDS_APPROVAL_REMOVED =
  "needsApproval is no longer supported: approval follows the session's permission mode";

/** Strict, so the removed `needsApproval` flag fails loudly instead of being silently dropped. */
function strictStep<T extends z.ZodRawShape>(shape: T): z.ZodObject<T, z.core.$strict> {
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys" && issue.keys.includes("needsApproval")
        ? NEEDS_APPROVAL_REMOVED
        : undefined,
  });
}

const CommandStepSchema = strictStep({
  type: z.literal("command"),
  command: z.string().min(1),
  output: z.string(),
  exitCode: z.number().int(),
});
const FileChangeStepSchema = strictStep({
  type: z.literal("file_change"),
  path: z.string().min(1),
  content: z.string(),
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
const TokensStepSchema = z.object({
  type: z.literal("tokens"),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
});
const QuotaStepSchema = z.object({
  type: z.literal("quota"),
  usedPercent: z.number().min(0).max(100),
});
const FailStepSchema = z.object({ type: z.literal("fail"), failure: FailureSchema });
const UsageLimitStepSchema = z.object({
  type: z.literal("usage_limit"),
  resetsAt: z.iso.datetime(),
});
const BackgroundStepSchema = z.object({
  type: z.literal("background"),
  pendingCount: z.number().int().nonnegative(),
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
  TokensStepSchema,
  QuotaStepSchema,
  FailStepSchema,
  UsageLimitStepSchema,
  BackgroundStepSchema,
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

/** What the session remembers between its turns, for derived steps to read and record into. */
export interface ScenarioMemory {
  /** Task id the last team worker reply wrote, so a later fix turn rewrites the same file. */
  lastTaskId: string | null;
}

/** What a scenario needs to know about the turn it plays. */
export interface ScenarioInput {
  readonly text: string;
  /** ISO-8601 time from the adapter clock. */
  readonly now: string;
  /** The role prompt the session was opened with (systemPromptAppend), or null. */
  readonly role: string | null;
  readonly memory: ScenarioMemory;
}

/** Static steps, or steps derived from the turn input (team replies quote the goal and task id). */
export type ScenarioSteps = readonly ReplayStep[] | ((input: ScenarioInput) => ReplayStep[]);

/** What the matcher works with: custom scenarios and built-ins share this shape. */
export interface ScenarioEntry {
  readonly id: string;
  readonly title: string;
  readonly match: string;
  /** Also tested against the session's role prompt, so a role prompt can route a turn. */
  readonly matchesRole?: boolean;
  readonly steps: ScenarioSteps;
}
