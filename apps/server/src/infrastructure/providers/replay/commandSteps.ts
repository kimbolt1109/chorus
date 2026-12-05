import type { TurnItem } from "@chorus/core";

import { approvalRequest, awaitRequest } from "./requestFlow.js";
import type { ReplayStep } from "./scenarios.js";
import { gateStep } from "./permissionGate.js";
import type { StepContext, StepOutcome } from "./stepContext.js";
import { changeKindFor, writeWorkspaceFile } from "./workspaceFiles.js";

type CommandStep = Extract<ReplayStep, { type: "command" }>;
type FileChangeStep = Extract<ReplayStep, { type: "file_change" }>;

/** Same cap the persisted command item uses for its outputPreview. */
const OUTPUT_PREVIEW_MAX = 16_384;

const commandKey = (command: string): string => `command:${command}`;
const fileKey = (path: string): string => `file:${path}`;

function publishNotice(ctx: StepContext, text: string, level: "info" | "warning" = "info"): void {
  ctx.ledger.publish({ type: "notice", id: ctx.newId(), status: "completed", level, text });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function splitOutput(output: string): string[] {
  return output.split(/(?<=\n)/).filter((piece) => piece !== "");
}

function previewOf(output: string): { text: string; truncated: boolean } {
  if (output.length <= OUTPUT_PREVIEW_MAX) return { text: output, truncated: false };
  return { text: output.slice(-OUTPUT_PREVIEW_MAX), truncated: true };
}

export async function runCommand(ctx: StepContext, step: CommandStep): Promise<StepOutcome> {
  const id = ctx.newId();
  const base = { type: "command" as const, id, command: step.command, cwd: ctx.cwd };
  const verdict = gateStep({
    mode: ctx.mode,
    kind: "command",
    needsApproval: step.needsApproval === true,
    remembered: ctx.remembered.has(commandKey(step.command)),
  });
  if (verdict === "decline") {
    ctx.ledger.publish({ ...base, status: "declined", outputTruncated: false });
    publishNotice(ctx, `Plan mode declined the command: ${step.command}`);
    return { kind: "continue" };
  }
  if (verdict === "ask") {
    ctx.ledger.publish({ ...base, status: "pending", outputTruncated: false });
    const decided = await awaitRequest(
      ctx,
      approvalRequest(ctx, "command", "Run a command", step.command),
    );
    if (decided.status === "cancelled") return { kind: "stopped" };
    if (decided.status !== "allowed") {
      ctx.ledger.publish({ ...base, status: "declined", outputTruncated: false });
      return { kind: "continue" };
    }
    if (decided.remember) ctx.remembered.add(commandKey(step.command));
  }
  ctx.ledger.publish({ ...base, status: "running", outputTruncated: false });
  for (const chunk of splitOutput(step.output)) {
    await ctx.scheduler.tick(ctx.signal);
    if (ctx.signal.aborted) return { kind: "stopped" };
    ctx.emit({ type: "output.delta", itemId: id, text: chunk });
  }
  const preview = previewOf(step.output);
  ctx.ledger.publish({
    ...base,
    status: step.exitCode === 0 ? "completed" : "failed",
    exitCode: step.exitCode,
    outputPreview: preview.text,
    outputTruncated: preview.truncated,
  });
  return { kind: "continue" };
}

export async function runFileChange(ctx: StepContext, step: FileChangeStep): Promise<StepOutcome> {
  const id = ctx.newId();
  const kind = await changeKindFor(ctx.cwd, step.path);
  if (kind === "refused") {
    ctx.ledger.publish({ type: "file_change", id, status: "failed", changes: [] });
    publishNotice(ctx, `Refused to write outside the workspace: ${step.path}`, "warning");
    return { kind: "continue" };
  }
  const base = { type: "file_change" as const, id, changes: [{ path: step.path, kind }] };
  const verdict = gateStep({
    mode: ctx.mode,
    kind: "file_change",
    needsApproval: step.needsApproval === true,
    remembered: ctx.remembered.has(fileKey(step.path)),
  });
  if (verdict === "decline") {
    ctx.ledger.publish({ ...base, status: "declined" });
    publishNotice(ctx, `Plan mode declined the file change: ${step.path}`);
    return { kind: "continue" };
  }
  if (verdict === "ask") {
    ctx.ledger.publish({ ...base, status: "pending" });
    const decided = await awaitRequest(
      ctx,
      approvalRequest(ctx, "file_change", `Write ${step.path}`, step.path),
    );
    if (decided.status === "cancelled") return { kind: "stopped" };
    if (decided.status !== "allowed") {
      ctx.ledger.publish({ ...base, status: "declined" });
      return { kind: "continue" };
    }
    if (decided.remember) ctx.remembered.add(fileKey(step.path));
  }
  ctx.ledger.publish({ ...base, status: "running" });
  if (ctx.signal.aborted) return { kind: "stopped" };
  try {
    await writeWorkspaceFile(ctx.cwd, step.path, step.content);
  } catch (error) {
    ctx.ledger.publish({ ...base, status: "failed" });
    publishNotice(ctx, `Could not write ${step.path}: ${messageOf(error)}`, "warning");
    return { kind: "continue" };
  }
  const completed: TurnItem = { ...base, status: "completed" };
  ctx.ledger.publish(completed);
  return { kind: "continue" };
}
