import { runCommand, runFileChange } from "./commandSteps.js";
import { failTurn, usageLimitFailure } from "./failureSteps.js";
import { runQuestion } from "./requestFlow.js";
import type { ReplayStep } from "./scenarios.js";
import type { StepContext, StepOutcome } from "./stepContext.js";
import { runSubagent, streamMessage } from "./streamingSteps.js";
import {
  reportBackground,
  reportQuota,
  reportTokens,
  runTodo,
  runToolCall,
  waitDelay,
} from "./simpleSteps.js";

/** Plays one scripted step against the turn context. */
export async function runStep(step: ReplayStep, ctx: StepContext): Promise<StepOutcome> {
  switch (step.type) {
    case "text":
      return streamMessage(ctx, "assistant_message", step.text);
    case "reasoning":
      return streamMessage(ctx, "reasoning", step.text);
    case "command":
      return runCommand(ctx, step);
    case "file_change":
      return runFileChange(ctx, step);
    case "tool_call":
      return runToolCall(ctx, step);
    case "todo":
      return runTodo(ctx, step);
    case "question":
      return runQuestion(ctx, step);
    case "subagent":
      return runSubagent(ctx, step);
    case "delay":
      return waitDelay(ctx, step.ms);
    case "tokens":
      return reportTokens(ctx, step);
    case "quota":
      return reportQuota(ctx, step);
    case "fail":
      return failTurn(ctx, step.failure);
    case "usage_limit":
      return failTurn(ctx, usageLimitFailure(step.resetsAt));
    case "background":
      return reportBackground(ctx, step);
  }
}
