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

/**
 * A verdict kept as failed, with everything the replies held against the answers. One that `first`
 * already failed keeps the score of that reply: the score of a pass that was not taken would let
 * the round win over a better one.
 */
function asFailed(
  block: CouncilVerificationBlock,
  first: VerdictObjections | undefined,
  own?: VerdictObjections,
): CouncilVerificationBlock {
  const named = (check: string) => check.trim().toLowerCase();
  const held = [first, own];
  const unmet = new Set(held.flatMap((entry) => entry?.unmetChecks ?? []).map(named));
  const fixes = held.flatMap((entry) => entry?.requiredFixes ?? []);
  return {
    ...block,
    passed: false,
    score: first === undefined ? block.score : (first.score ?? 0),
    checks: block.checks.map((check) =>
      unmet.has(named(check.check)) ? { ...check, met: false } : check,
    ),
    requiredFixes: [...new Set([...fixes, ...block.requiredFixes])],
  };
}

const UNREAD_EVIDENCE = "The verifier called it unmet in a reply that could not be read.";

/** The verdict of a reply that failed the round, when no block came to put it in. */
function failedInWords(held: VerdictObjections): CouncilVerificationBlock {
  const unmet = held.unmetChecks.filter((check) => check.trim() !== "");
  return {
    passed: false,
    winningLabel: null,
    score: held.score ?? 0,
    checks: unmet.map((check) => ({ check, met: false, evidence: UNREAD_EVIDENCE })),
    requiredFixes: held.requiredFixes,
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

  const prompt = buildVerifierPrompt({
    question: council.question,
    context: council.context,
    plan,
    answers: shown.map((a) => ({ label: a.label, rawText: a.rawText, block: a.block })),
    critiques: orderForReader(roundCritiques, reader).map((c) => ({
      label: c.label,
      block: c.block,
    })),
  });

  // A pass the rules refuse is still a verdict, and so is a failure nobody could repair. It is kept
  // as a failed one, so that the loop goes on with what it asked to have fixed and the chair sees it.
  const kept: { refused?: { rawText: string; block: CouncilVerificationBlock } } = {};

  /** Asks for a verdict, in the seat's own session or in a fresh one. */
  const askVerifier = async (session: "own" | "fresh") => {
    // What a reply that was not taken held against a pass, whether or not it could be read.
    let held: { rawText: string; objections: VerdictObjections } | undefined;
    let isRepair = false;
    let unclear = false;
    const outcome = await runStructuredCouncilTurn({
      turnRunner: ctx.turnRunner,
      councilId: ctx.councilId,
      seat: verifier,
      projectId: council.projectId,
      prompt,
      ...(session === "fresh" ? { threadId: null } : {}),
      signal: ctx.signal,
      usage: ctx.usage,
      tag: "uriel-verification",
      exampleJson: verificationExample(labels),
      parse: (rawText) => {
        const parsed = parseCouncilVerificationBlock(rawText, {
          labels,
          acceptanceChecks: plan?.acceptanceChecks ?? [],
          round,
        });
        if (parsed.ok) {
          if (!parsed.data.passed || held === undefined) return parsed;
          // A repair is asked for a readable verdict. Leaving something out does not make it done.
          kept.refused ??= { rawText: held.rawText, block: asFailed(parsed.data, held.objections) };
          return {
            ok: false,
            error:
              "Verification cannot mark passed: true after failing the round or asking for a fix",
          };
        }
        if (parsed.refused !== undefined) {
          const block = asFailed(parsed.refused, held?.objections, parsed.objections);
          kept.refused = { rawText, block };
        }
        if (parsed.objections !== undefined) held ??= { rawText, objections: parsed.objections };
        // Asked to repair a verdict it never gave, a verifier would be guessing.
        unclear = !isRepair && parsed.unclear === true;
        isRepair = true;
        return { ok: false, error: parsed.error, repairable: !unclear };
      },
    });
    if (!outcome.ok && held !== undefined) {
      kept.refused ??= { rawText: held.rawText, block: failedInWords(held.objections) };
    }
    return { outcome, unclear };
  };

  const first = await askVerifier("own");
  if (ctx.isCancelled()) return null;
  const { outcome } = first.unclear ? await askVerifier("fresh") : first;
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
