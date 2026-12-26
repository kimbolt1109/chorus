import {
  buildChairDecisionPrompt,
  parseCouncilDecisionBlock,
  rankCouncilVoices,
  type Council,
  type CouncilEvent,
  type CouncilSeat,
} from "@chorus/core";

import type { CouncilTurnRunner } from "./councilPorts.js";
import { runStructuredCouncilTurn, type MutableTokenUsage } from "./councilTurns.js";

const DECISION_EXAMPLE =
  '{"recommendation":"...","reasons":["..."],"agreement":"unanimous|majority|split","dissent":[{"label":"B","point":"..."}],"confidence":"low|medium|high","openQuestions":[],"nextSteps":["..."]}';

export interface ChairDecisionContext {
  readonly councilId: string;
  readonly turnRunner: CouncilTurnRunner;
  readonly signal: AbortSignal;
  readonly usage: MutableTokenUsage;
  readonly isCancelled: () => boolean;
  readonly clock: () => string;
  readonly emit: (event: CouncilEvent) => void;
  readonly getCouncil: () => Council;
}

/**
 * Runs the Chair synthesis phase, automatically promoting the highest-ranked voice via
 * `rankCouncilVoices` with `fallbackChair: true` if the assigned chair fails.
 */
export async function runChairDecisionPhase(
  ctx: ChairDecisionContext,
  decisionRound: number,
  answerRounds: readonly number[],
  verificationStartRound: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const council = ctx.getCouncil();
  const chairSeat = council.seats.find((seat) => seat.role === "chair");
  if (chairSeat === undefined) {
    ctx.emit({
      type: "council.status",
      status: "failed",
      error: "Council has no chair seat",
      at: ctx.clock(),
    });
    return;
  }

  ctx.emit({
    type: "council.status",
    status: "deciding",
    round: decisionRound,
    at: ctx.clock(),
  });

  const roundSet = new Set(answerRounds);
  const multiRound = answerRounds.length > 1;
  const chairAnswers = council.answers
    .filter((answer) => roundSet.has(answer.round))
    .map((answer) => ({
      label: answer.label,
      rawText: multiRound ? `[Round ${answer.round}]\n${answer.rawText}` : answer.rawText,
      block: answer.block,
    }));
  const chairCritiques = council.critiques
    .filter((critique) => critique.round === decisionRound)
    .map((critique) => ({ label: critique.label, block: critique.block }));
  const chairVerifications = council.verifications
    .filter((verification) => verification.round >= verificationStartRound)
    .map((verification) => ({ round: verification.round, block: verification.block }));

  const decisionPrompt = buildChairDecisionPrompt({
    question: council.question,
    context: council.context,
    format: council.format,
    plan: council.plan,
    answers: chairAnswers,
    critiques: chairCritiques,
    verifications: chairVerifications,
    previousDecisionSummary,
  });

  ctx.emit({
    type: "council.seat.updated",
    seatId: chairSeat.seatId,
    status: "working",
    at: ctx.clock(),
  });

  const chairOutcome = await runStructuredCouncilTurn({
    turnRunner: ctx.turnRunner,
    councilId: ctx.councilId,
    seat: chairSeat,
    projectId: council.projectId,
    prompt: decisionPrompt,
    signal: ctx.signal,
    usage: ctx.usage,
    tag: "uriel-decision",
    exampleJson: DECISION_EXAMPLE,
    parse: parseCouncilDecisionBlock,
  });

  if (ctx.isCancelled()) return;

  if (chairOutcome.ok) {
    const now = ctx.clock();
    ctx.emit({
      type: "council.seat.updated",
      seatId: chairSeat.seatId,
      status: "done",
      threadId: chairOutcome.threadId,
      absentReason: null,
      at: now,
    });
    ctx.emit({
      type: "council.decision.recorded",
      decision: {
        seatId: chairSeat.seatId,
        round: decisionRound,
        rawText: chairOutcome.rawText,
        block: chairOutcome.value,
        fallbackChair: false,
        at: now,
      },
    });
    return;
  }

  ctx.emit({
    type: "council.seat.updated",
    seatId: chairSeat.seatId,
    status: "failed",
    threadId: chairOutcome.threadId,
    absentReason: chairOutcome.reason,
    at: ctx.clock(),
  });

  const fallbackCandidates = orderedFallbackChairs(ctx.getCouncil(), decisionRound, answerRounds);
  for (const candidate of fallbackCandidates) {
    if (ctx.isCancelled()) return;
    const fallbackOutcome = await runStructuredCouncilTurn({
      turnRunner: ctx.turnRunner,
      councilId: ctx.councilId,
      seat: candidate,
      roleOverride: "chair",
      projectId: council.projectId,
      prompt: decisionPrompt,
      threadId: null,
      signal: ctx.signal,
      usage: ctx.usage,
      tag: "uriel-decision",
      exampleJson: DECISION_EXAMPLE,
      parse: parseCouncilDecisionBlock,
    });
    if (ctx.isCancelled()) return;
    if (fallbackOutcome.ok) {
      const now = ctx.clock();
      ctx.emit({
        type: "council.decision.recorded",
        decision: {
          seatId: candidate.seatId,
          round: decisionRound,
          rawText: fallbackOutcome.rawText,
          block: fallbackOutcome.value,
          fallbackChair: true,
          at: now,
        },
      });
      return;
    }
  }

  if (ctx.isCancelled()) return;
  ctx.emit({
    type: "council.status",
    status: "failed",
    error: `Chair failed (${chairOutcome.reason}) and no fallback voice produced a valid decision`,
    at: ctx.clock(),
  });
}

function orderedFallbackChairs(
  council: Council,
  decisionRound: number,
  answerRounds: readonly number[],
): CouncilSeat[] {
  let rankedLabels = rankCouncilVoices(council, decisionRound);
  if (rankedLabels.length === 0 && answerRounds[0] !== undefined) {
    rankedLabels = rankCouncilVoices(council, answerRounds[0]);
  }
  const voiceByLabel = new Map(
    council.seats.filter((seat) => seat.role === "voice").map((seat) => [seat.label, seat]),
  );
  const rankedSeats = rankedLabels
    .map((label) => voiceByLabel.get(label))
    .filter((seat): seat is CouncilSeat => seat !== undefined);
  const healthy = rankedSeats.filter(
    (seat) => seat.status !== "absent" && seat.status !== "failed",
  );
  const degraded = rankedSeats.filter(
    (seat) => seat.status === "absent" || seat.status === "failed",
  );
  return [...healthy, ...degraded];
}
