import {
  buildVerifierPrompt,
  parseCouncilVerificationBlock,
  verificationExample,
  type CouncilAnswerRecord,
  type CouncilCritiqueRecord,
  type CouncilPlanBlock,
  type CouncilVerificationBlock,
  type CouncilVerificationRecord,
  type VerdictObjections,
} from "@chorus/core";

import { runStructuredCouncilTurn } from "./councilTurns.js";
import { orderForReader } from "./readerOrder.js";
import type { RoundContext } from "./roundContext.js";

/** A verdict kept as failed, with everything the replies held against the answers. */
function asFailed(
  block: CouncilVerificationBlock,
  ...held: (VerdictObjections | undefined)[]
): CouncilVerificationBlock {
  const named = (check: string) => check.trim().toLowerCase();
  const unmet = new Set(held.flatMap((entry) => entry?.unmetChecks ?? []).map(named));
  const fixes = held.flatMap((entry) => entry?.requiredFixes ?? []);
  return {
    ...block,
    passed: false,
    checks: block.checks.map((check) =>
      unmet.has(named(check.check)) ? { ...check, met: false } : check,
    ),
    requiredFixes: [...new Set([...fixes, ...block.requiredFixes])],
  };
}

/**
 * Has the verifier seat check one round's answers. Null when there is no verifier, the council was
 * cancelled, or no verdict could be read.
 */
export async function runVerifierPhase(
  ctx: RoundContext,
  round: number,
  plan: CouncilPlanBlock | null,
  roundAnswers: readonly CouncilAnswerRecord[],
  roundCritiques: readonly CouncilCritiqueRecord[],
): Promise<CouncilVerificationRecord | null> {
  const council = ctx.getCouncil();
  const verifier = council.seats.find((seat) => seat.role === "verifier");
  if (verifier === undefined) return null;

  ctx.emit({ type: "council.status", status: "verifying", round, at: ctx.clock() });
  ctx.emit({
    type: "council.seat.updated",
    seatId: verifier.seatId,
    status: "working",
    at: ctx.clock(),
  });

  const reader = { councilId: ctx.councilId, round, seatId: verifier.seatId };
  const shown = orderForReader(roundAnswers, reader);
  const labels = shown.map((answer) => answer.label);

  // A pass the rules refuse is still a verdict. It is kept as a failed one, so that the loop goes
  // on with what it asked to have fixed and the chair sees it.
  const kept: { refused?: { rawText: string; block: CouncilVerificationBlock } } = {};
  // What a reply that was not taken held against a pass, whether or not it could be read.
  let held: { rawText: string; objections: VerdictObjections } | undefined;

  const outcome = await runStructuredCouncilTurn({
    turnRunner: ctx.turnRunner,
    councilId: ctx.councilId,
    seat: verifier,
    projectId: council.projectId,
    prompt: buildVerifierPrompt({
      question: council.question,
      context: council.context,
      plan,
      answers: shown.map((a) => ({ label: a.label, rawText: a.rawText, block: a.block })),
      critiques: orderForReader(roundCritiques, reader).map((c) => ({
        label: c.label,
        block: c.block,
      })),
    }),
    signal: ctx.signal,
    usage: ctx.usage,
    tag: "uriel-verification",
    exampleJson: verificationExample(labels),
    parse: (rawText) => {
      const parsed = parseCouncilVerificationBlock(rawText, {
        labels,
        acceptanceChecks: plan?.acceptanceChecks ?? [],
      });
      if (parsed.ok) {
        if (!parsed.data.passed || held === undefined) return parsed;
        // A repair is asked for a readable verdict. Leaving something out does not make it done.
        kept.refused ??= { rawText: held.rawText, block: asFailed(parsed.data, held.objections) };
        return {
          ok: false,
          error: "Verification cannot mark passed: true after asking for fixes or an unmet check",
        };
      }
      if (parsed.refused !== undefined) {
        const block = asFailed(parsed.refused, held?.objections, parsed.objections);
        kept.refused = { rawText, block };
      }
      if (parsed.objections !== undefined) held ??= { rawText, objections: parsed.objections };
      return parsed;
    },
  });

  if (ctx.isCancelled()) return null;

  const verdict = outcome.ok ? { rawText: outcome.rawText, block: outcome.value } : kept.refused;
  const now = ctx.clock();
  ctx.emit({
    type: "council.seat.updated",
    seatId: verifier.seatId,
    status: verdict === undefined ? "absent" : "done",
    threadId: outcome.threadId,
    absentReason: outcome.ok ? null : outcome.reason,
    at: now,
  });
  if (verdict === undefined) return null;

  const record: CouncilVerificationRecord = {
    seatId: verifier.seatId,
    round,
    ...verdict,
    at: now,
  };
  ctx.emit({ type: "council.verification.recorded", verification: record });
  return record;
}
