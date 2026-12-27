import { replayUsage } from "./replayQuota.js";
import type { ReplayStep } from "./scenarios.js";
import type { StepContext, StepOutcome } from "./stepContext.js";

type BackgroundStep = Extract<ReplayStep, { type: "background" }>;
type ToolCallStep = Extract<ReplayStep, { type: "tool_call" }>;
type TodoStep = Extract<ReplayStep, { type: "todo" }>;
type QuotaStep = Extract<ReplayStep, { type: "quota" }>;
type TokensStep = Extract<ReplayStep, { type: "tokens" }>;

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

/** Reports background work still running, the way a real CLI does while a turn runs. */
export function reportBackground(ctx: StepContext, step: BackgroundStep): StepOutcome {
  ctx.emit({ type: "background.updated", pendingCount: step.pendingCount });
  return { kind: "continue" };
}

/** Reports token usage the way a real CLI does mid-turn, before the turn settles. */
export function reportTokens(ctx: StepContext, step: TokensStep): StepOutcome {
  ctx.emit({
    type: "tokens.updated",
    tokens: {
      inputTokens: step.inputTokens,
      outputTokens: step.outputTokens,
      ...(step.cachedInputTokens === undefined
        ? {}
        : { cachedInputTokens: step.cachedInputTokens }),
    },
  });
  return { kind: "continue" };
}

/** Reports that this much of the 5-hour window is used, the way a real CLI does while a turn runs. */
export function reportQuota(ctx: StepContext, step: QuotaStep): StepOutcome {
  const usage = replayUsage(ctx.profileId, ctx.clock());
  const windows = usage.windows.map((window) =>
    window.id === "five_hour" ? { ...window, usedPercent: step.usedPercent } : window,
  );
  ctx.emit({ type: "quota.updated", usage: { ...usage, windows, source: "live-event" } });
  return { kind: "continue" };
}
