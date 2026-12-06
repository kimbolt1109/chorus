import type { ItemStatus, TurnItem } from "@chorus/core";

import type { ReplayStep } from "./scenarios.js";
import type { StepContext, StepOutcome } from "./stepContext.js";
import { chunkText } from "./textChunks.js";

type MessageKind = "assistant_message" | "reasoning";
type SubagentStep = Extract<ReplayStep, { type: "subagent" }>;

interface MessageSnapshot {
  id: string;
  status: ItemStatus;
  text: string;
  streaming: boolean;
  parentItemId: string | undefined;
}

function messageItem(kind: MessageKind, snapshot: MessageSnapshot): TurnItem {
  const { id, status, text, streaming, parentItemId } = snapshot;
  const parent = parentItemId === undefined ? {} : { parentItemId };
  return kind === "reasoning"
    ? { id, status, ...parent, type: "reasoning", text, streaming }
    : { id, status, ...parent, type: "assistant_message", text, streaming };
}

/** Streams `text` as whole-text snapshots: a running item grows, the last snapshot is final. */
export async function streamMessage(
  ctx: StepContext,
  kind: MessageKind,
  text: string,
  parentItemId?: string,
): Promise<StepOutcome> {
  const id = ctx.newId();
  const snapshot = (status: ItemStatus, shown: string, streaming: boolean): TurnItem =>
    messageItem(kind, { id, status, text: shown, streaming, parentItemId });
  const chunks = chunkText(text);
  ctx.ledger.publish(snapshot("running", "", true));
  if (chunks.length === 0) {
    ctx.ledger.publish(snapshot("completed", "", false));
    return { kind: "continue" };
  }
  let shown = "";
  for (const [index, chunk] of chunks.entries()) {
    await ctx.scheduler.tick(ctx.signal);
    if (ctx.signal.aborted) return { kind: "stopped" };
    shown += chunk;
    const last = index === chunks.length - 1;
    ctx.ledger.publish(
      last ? snapshot("completed", shown, false) : snapshot("running", shown, true),
    );
  }
  return { kind: "continue" };
}

/** A subagent item whose reply streams nested under it (parentItemId points at the subagent). */
export async function runSubagent(ctx: StepContext, step: SubagentStep): Promise<StepOutcome> {
  const id = ctx.newId();
  ctx.ledger.publish({
    type: "subagent",
    id,
    status: "running",
    name: step.name,
    description: step.description,
  });
  const reply = await streamMessage(ctx, "assistant_message", step.text, id);
  if (reply.kind !== "continue") return reply;
  ctx.ledger.publish({
    type: "subagent",
    id,
    status: "completed",
    name: step.name,
    description: step.description,
    summary: step.text,
  });
  return { kind: "continue" };
}
