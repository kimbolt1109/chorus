import { ValidationError, type RequestDecision, type RuntimeRequest } from "@chorus/core";

/** How a pending approval or question was settled, in the terms the scripted steps care about. */
export type RequestVerdict =
  | { status: "allowed"; remember: boolean }
  | { status: "rejected" }
  | { status: "answered"; answers: Record<string, string> }
  | { status: "declined" }
  | { status: "cancelled" };

/** Maps a user decision onto a request; throws ValidationError when the decision does not fit it. */
export function verdictFor(request: RuntimeRequest, decision: RequestDecision): RequestVerdict {
  return request.kind === "approval"
    ? approvalVerdict(request, decision)
    : questionVerdict(request, decision);
}

function approvalVerdict(
  request: Extract<RuntimeRequest, { kind: "approval" }>,
  decision: RequestDecision,
): RequestVerdict {
  if (decision.type === "answers") {
    throw new ValidationError(`approval "${request.id}" takes an option or a decline, not answers`);
  }
  if (decision.type === "decline") return { status: "rejected" };
  const option = request.options.find((candidate) => candidate.id === decision.optionId);
  if (option === undefined) {
    throw new ValidationError(`option "${decision.optionId}" is not offered by "${request.id}"`);
  }
  if (option.kind === "allow_once") return { status: "allowed", remember: false };
  if (option.kind === "allow_always") return { status: "allowed", remember: true };
  return { status: "rejected" };
}

function questionVerdict(
  request: Extract<RuntimeRequest, { kind: "question" }>,
  decision: RequestDecision,
): RequestVerdict {
  if (decision.type === "option") {
    throw new ValidationError(`question "${request.id}" takes answers or a decline, not an option`);
  }
  if (decision.type === "decline") return { status: "declined" };
  const known = new Set(request.questions.map((question) => question.id));
  for (const questionId of Object.keys(decision.answers)) {
    if (!known.has(questionId)) {
      throw new ValidationError(`question "${request.id}" has no question "${questionId}"`);
    }
  }
  return { status: "answered", answers: decision.answers };
}
