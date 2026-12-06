import type { ReplayStep } from "./scenarios.js";
import type { StepContext, StepOutcome } from "./stepContext.js";

type ToolCallStep = Extract<ReplayStep, { type: "tool_call" }>;
type TodoStep = Extract<ReplayStep, { type: "todo" }>;

export async function runToolCall(ctx: StepContext, step: ToolCallStep): Promise<StepOutcome> {
  const id = ctx.newId();
  const base = {
    type: "tool_call" as const,
    id,
    toolName: `replay.${step.kind}`,
    kind: step.kind,
    title: step.title,
  };
  ctx.ledger.publish({ ...base, status: "running" });
  await ctx.scheduler.tick(ctx.signal);
  if (ctx.signal.aborted) return { kind: "stopped" };
  ctx.ledger.publish({
    ...base,
    status: "completed",
    resultPreview: `Scripted ${step.kind} result for "${step.title}".`,
  });
  return { kind: "continue" };
}

export function runTodo(ctx: StepContext, step: TodoStep): StepOutcome {
  ctx.ledger.publish({
    type: "todo_list",
    id: ctx.newId(),
    status: "completed",
    entries: step.items,
  });
  return { kind: "continue" };
}

export async function waitDelay(ctx: StepContext, ms: number): Promise<StepOutcome> {
  await ctx.scheduler.delay(ms, ctx.signal);
  return ctx.signal.aborted ? { kind: "stopped" } : { kind: "continue" };
}
