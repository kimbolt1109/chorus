import type { ItemStatus, RequestOption, RuntimeRequest } from "@chorus/core";

import type { RequestVerdict } from "./requestDecisions.js";
import type { ReplayStep } from "./scenarios.js";
import type { StepContext, StepOutcome } from "./stepContext.js";

type QuestionStep = Extract<ReplayStep, { type: "question" }>;
type ApprovalSubject = Extract<RuntimeRequest, { kind: "approval" }>["subject"];

export const APPROVAL_OPTIONS: readonly RequestOption[] = [
  { id: "allow_once", label: "Allow once", kind: "allow_once" },
  { id: "allow_always", label: "Always allow in this session", kind: "allow_always" },
  { id: "reject_once", label: "Reject", kind: "reject_once" },
];

export function approvalRequest(
  ctx: StepContext,
  subject: ApprovalSubject,
  title: string,
  detail: string,
): RuntimeRequest {
  return {
    kind: "approval",
    id: ctx.newId(),
    subject,
    title,
    detail,
    options: [...APPROVAL_OPTIONS],
    openedAt: ctx.clock(),
  };
}

function markerStatus(verdict: RequestVerdict): ItemStatus {
  switch (verdict.status) {
    case "allowed":
    case "answered":
      return "completed";
    case "rejected":
    case "declined":
      return "declined";
    case "cancelled":
      return "interrupted";
  }
}

/**
 * Shows the inline request marker while the user decides, then settles it with the verdict. A turn
 * that is already interrupted opens no request, so it gets no marker either.
 */
export async function awaitRequest(
  ctx: StepContext,
  request: RuntimeRequest,
): Promise<RequestVerdict> {
  if (ctx.signal.aborted) return { status: "cancelled" };
  const markerId = ctx.newId();
  ctx.ledger.publish({ type: "request", id: markerId, status: "running", requestId: request.id });
  const verdict = await ctx.requests.open(request, ctx.signal);
  ctx.ledger.publish({
    type: "request",
    id: markerId,
    status: markerStatus(verdict),
    requestId: request.id,
  });
  return verdict;
}

export async function runQuestion(ctx: StepContext, step: QuestionStep): Promise<StepOutcome> {
  const request: RuntimeRequest = {
    kind: "question",
    id: ctx.newId(),
    title: step.title,
    questions: step.questions,
    openedAt: ctx.clock(),
  };
  const verdict = await awaitRequest(ctx, request);
  return verdict.status === "cancelled" ? { kind: "stopped" } : { kind: "continue" };
}
