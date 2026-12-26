import {
  bestScoredRound,
  buildCrossCheckPrompt,
  buildFuguDecomposePrompt,
  buildVerifierPrompt,
  buildVoiceAnswerPrompt,
  critiqueExample,
  parseCouncilAnswerBlock,
  parseCouncilCritiqueBlock,
  parseCouncilPlanBlock,
  parseCouncilVerificationBlock,
  verificationExample,
  type Council,
  type CouncilAnswerRecord,
  type CouncilCritiqueRecord,
  type CouncilEvent,
  type CouncilPlanBlock,
  type CouncilSeat,
  type CouncilVerificationBlock,
  type CouncilVerificationRecord,
} from "@chorus/core";

import { runChairDecisionPhase } from "./councilChair.js";
import type { CouncilTurnRunner } from "./councilPorts.js";
import {
  buildDebateRebuttalContext,
  formatInsufficientVoicesError,
  runStructuredCouncilTurn,
  type MutableTokenUsage,
} from "./councilTurns.js";
import { orderForReader } from "./readerOrder.js";

const MIN_VOICES_REQUIRED = 2;

const PLAN_EXAMPLE =
  '{"summary":"...","subproblems":["..."],"acceptanceChecks":["..."],"suggestedLenses":["..."]}';
const ANSWER_EXAMPLE =
  '{"position":"one-sentence stance","confidence":"low|medium|high","keyPoints":["..."]}';

export interface RoundContext {
  readonly councilId: string;
  readonly turnRunner: CouncilTurnRunner;
  readonly signal: AbortSignal;
  readonly usage: MutableTokenUsage;
  readonly isCancelled: () => boolean;
  readonly clock: () => string;
  readonly emit: (event: CouncilEvent) => void;
  readonly getCouncil: () => Council;
}

/** Runs all 4 formats according to `council.format`. */
export async function executeCouncilFormat(
  ctx: RoundContext,
  startRound: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const initial = ctx.getCouncil();
  switch (initial.format) {
    case "quick_poll":
      await runQuickPoll(ctx, startRound, previousDecisionSummary);
      return;
    case "council":
      await runStandardCouncil(ctx, startRound, previousDecisionSummary);
      return;
    case "debate":
      await runDebate(ctx, startRound, previousDecisionSummary);
      return;
    case "fugu":
      await runFugu(ctx, startRound, previousDecisionSummary);
      return;
  }
}

async function runQuickPoll(
  ctx: RoundContext,
  round: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const answered = await runVoiceAnswers(ctx, round, (seat, index, council) =>
    buildVoiceAnswerPrompt({
      question: council.question,
      context: council.context,
      format: council.format,
      lens: seat.lens ?? council.plan?.suggestedLenses[index] ?? null,
      plan: null,
      previousDecisionSummary,
    }),
  );
  if (ctx.isCancelled()) return;
  if (answered.length < MIN_VOICES_REQUIRED) {
    failInsufficientVoices(ctx, answered.length);
    return;
  }
  await runChairDecisionPhase(ctx, round, [round], round, previousDecisionSummary);
}

async function runStandardCouncil(
  ctx: RoundContext,
  round: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const answered = await runVoiceAnswers(ctx, round, (seat, index, council) =>
    buildVoiceAnswerPrompt({
      question: council.question,
      context: council.context,
      format: council.format,
      lens: seat.lens ?? council.plan?.suggestedLenses[index] ?? null,
      plan: null,
      previousDecisionSummary,
    }),
  );
  if (ctx.isCancelled()) return;
  if (answered.length < MIN_VOICES_REQUIRED) {
    failInsufficientVoices(ctx, answered.length);
    return;
  }
  await runCrossCheckRound(ctx, round, answered);
  if (ctx.isCancelled()) return;
  await runChairDecisionPhase(ctx, round, [round], round, previousDecisionSummary);
}

async function runDebate(
  ctx: RoundContext,
  startRound: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const round1 = startRound;
  const round1Answers = await runVoiceAnswers(ctx, round1, (seat, _index, council) =>
    buildVoiceAnswerPrompt({
      question: council.question,
      context: council.context,
      format: "debate",
      lens: seat.lens,
      plan: null,
      previousDecisionSummary,
    }),
  );
  if (ctx.isCancelled()) return;
  if (round1Answers.length < MIN_VOICES_REQUIRED) {
    failInsufficientVoices(ctx, round1Answers.length);
    return;
  }

  const round2 = startRound + 1;
  ctx.emit({ type: "council.status", status: "answering", round: round2, at: ctx.clock() });
  const round2Answers = await runVoiceAnswers(ctx, round2, (seat, _index, council) =>
    buildVoiceAnswerPrompt({
      question: council.question,
      context: buildDebateRebuttalContext(
        council.context,
        seat.label,
        orderForReader(round1Answers, {
          councilId: ctx.councilId,
          round: round2,
          seatId: seat.seatId,
        }),
      ),
      format: "debate",
      lens: seat.lens,
      plan: null,
    }),
  );
  if (ctx.isCancelled()) return;
  if (round2Answers.length === 0) {
    failInsufficientVoices(ctx, 0);
    return;
  }
  await runChairDecisionPhase(ctx, round2, [round1, round2], round2, previousDecisionSummary);
}

async function runFugu(
  ctx: RoundContext,
  startRound: number,
  previousDecisionSummary: string | null,
): Promise<void> {
  const plan = await runThinkerDecompose(ctx);
  if (ctx.isCancelled()) return;

  const council = ctx.getCouncil();
  let lastVerificationFixes: readonly string[] | undefined;
  let decisionRound = startRound;

  for (let attempt = 1; attempt <= council.maxVerificationRounds; attempt += 1) {
    const currentRound = startRound + attempt - 1;

    ctx.emit({
      type: "council.status",
      status: "answering",
      round: currentRound,
      at: ctx.clock(),
    });

    const answered = await runVoiceAnswers(ctx, currentRound, (seat, index, latest) =>
      buildVoiceAnswerPrompt({
        question: latest.question,
        context: latest.context,
        format: "fugu",
        lens: seat.lens ?? plan?.suggestedLenses[index] ?? null,
        plan,
        previousFixes: lastVerificationFixes,
        previousDecisionSummary: attempt === 1 ? previousDecisionSummary : null,
      }),
    );
    if (ctx.isCancelled()) return;
    if (answered.length < MIN_VOICES_REQUIRED) {
      // The rounds already scored are still good: fall back to the best of them.
      const kept = bestScoredRound(ctx.getCouncil().verifications, startRound);
      if (kept === null) {
        failInsufficientVoices(ctx, answered.length);
        return;
      }
      decisionRound = kept;
      break;
    }

    const critiques = await runCrossCheckRound(ctx, currentRound, answered);
    if (ctx.isCancelled()) return;

    const verification = await runVerifierPhase(ctx, currentRound, plan, answered, critiques);
    if (ctx.isCancelled()) return;

    // A round nobody could check is not known to be worse than the ones before it, so it stands.
    if (verification === null) {
      decisionRound = currentRound;
      break;
    }
    decisionRound = bestScoredRound(ctx.getCouncil().verifications, startRound) ?? currentRound;
    if (verification.block.passed) break;
    lastVerificationFixes = verification.block.requiredFixes;
  }

  await runChairDecisionPhase(
    ctx,
    decisionRound,
    [decisionRound],
    startRound,
    previousDecisionSummary,
  );
}

async function runThinkerDecompose(ctx: RoundContext): Promise<CouncilPlanBlock | null> {
  const council = ctx.getCouncil();
  const thinker = council.seats.find((seat) => seat.role === "thinker");
  if (thinker === undefined) return null;

  const voiceCount = council.seats.filter((seat) => seat.role === "voice").length;
  ctx.emit({
    type: "council.seat.updated",
    seatId: thinker.seatId,
    status: "working",
    at: ctx.clock(),
  });

  const outcome = await runStructuredCouncilTurn({
    turnRunner: ctx.turnRunner,
    councilId: ctx.councilId,
    seat: thinker,
    projectId: council.projectId,
    prompt: buildFuguDecomposePrompt({
      question: council.question,
      context: council.context,
      voiceCount,
    }),
    signal: ctx.signal,
    usage: ctx.usage,
    tag: "uriel-plan",
    exampleJson: PLAN_EXAMPLE,
    parse: parseCouncilPlanBlock,
  });

  if (ctx.isCancelled()) return null;

  if (!outcome.ok) {
    ctx.emit({
      type: "council.seat.updated",
      seatId: thinker.seatId,
      status: "absent",
      threadId: outcome.threadId,
      absentReason: outcome.reason,
      at: ctx.clock(),
    });
    return null;
  }

  const now = ctx.clock();
  ctx.emit({
    type: "council.seat.updated",
    seatId: thinker.seatId,
    status: "done",
    threadId: outcome.threadId,
    absentReason: null,
    at: now,
  });
  ctx.emit({
    type: "council.plan.recorded",
    plan: outcome.value,
    at: now,
  });
  return outcome.value;
}

async function runVoiceAnswers(
  ctx: RoundContext,
  round: number,
  buildPrompt: (seat: CouncilSeat, index: number, council: Council) => string,
): Promise<CouncilAnswerRecord[]> {
  const council = ctx.getCouncil();
  const activeVoices = council.seats.filter(
    (seat) => seat.role === "voice" && seat.status !== "absent" && seat.status !== "failed",
  );

  const results = await Promise.all(
    activeVoices.map(async (seat, index) => {
      if (ctx.isCancelled()) return null;
      ctx.emit({
        type: "council.seat.updated",
        seatId: seat.seatId,
        status: "working",
        at: ctx.clock(),
      });

      const outcome = await runStructuredCouncilTurn({
        turnRunner: ctx.turnRunner,
        councilId: ctx.councilId,
        seat,
        projectId: council.projectId,
        prompt: buildPrompt(seat, index, council),
        signal: ctx.signal,
        usage: ctx.usage,
        tag: "uriel-answer",
        exampleJson: ANSWER_EXAMPLE,
        parse: parseCouncilAnswerBlock,
      });

      if (ctx.isCancelled()) return null;

      if (!outcome.ok) {
        ctx.emit({
          type: "council.seat.updated",
          seatId: seat.seatId,
          status: "absent",
          threadId: outcome.threadId,
          absentReason: outcome.reason,
          at: ctx.clock(),
        });
        return null;
      }

      const now = ctx.clock();
      const record: CouncilAnswerRecord = {
        seatId: seat.seatId,
        label: seat.label,
        round,
        rawText: outcome.rawText,
        block: outcome.value,
        at: now,
      };
      ctx.emit({ type: "council.answer.recorded", answer: record });
      ctx.emit({
        type: "council.seat.updated",
        seatId: seat.seatId,
        status: "done",
        threadId: outcome.threadId,
        absentReason: null,
        at: now,
      });
      return record;
    }),
  );

  return results.filter((entry): entry is CouncilAnswerRecord => entry !== null);
}

async function runCrossCheckRound(
  ctx: RoundContext,
  round: number,
  roundAnswers: readonly CouncilAnswerRecord[],
): Promise<CouncilCritiqueRecord[]> {
  const council = ctx.getCouncil();
  ctx.emit({
    type: "council.status",
    status: "cross_checking",
    round,
    at: ctx.clock(),
  });

  const validLabels = roundAnswers.map((answer) => answer.label);
  const answerBySeatId = new Map(roundAnswers.map((answer) => [answer.seatId, answer]));
  const participatingSeats = council.seats.filter(
    (seat) => seat.role === "voice" && answerBySeatId.has(seat.seatId),
  );

  const results = await Promise.all(
    participatingSeats.map(async (seat) => {
      if (ctx.isCancelled()) return null;
      const ownAnswer = answerBySeatId.get(seat.seatId);
      if (ownAnswer === undefined) return null;

      ctx.emit({
        type: "council.seat.updated",
        seatId: seat.seatId,
        status: "working",
        at: ctx.clock(),
      });

      const others = orderForReader(
        roundAnswers.filter((answer) => answer.label !== seat.label),
        { councilId: ctx.councilId, round, seatId: seat.seatId },
      );

      const prompt = buildCrossCheckPrompt({
        question: council.question,
        context: council.context,
        ownLabel: seat.label,
        ownAnswer: ownAnswer.rawText,
        otherAnswers: others.map((answer) => ({
          label: answer.label,
          rawText: answer.rawText,
          position: answer.block.position,
        })),
      });

      const outcome = await runStructuredCouncilTurn({
        turnRunner: ctx.turnRunner,
        councilId: ctx.councilId,
        seat,
        projectId: council.projectId,
        prompt,
        signal: ctx.signal,
        usage: ctx.usage,
        tag: "uriel-critique",
        exampleJson: critiqueExample(others.map((answer) => answer.label)),
        parse: (rawText) => parseCouncilCritiqueBlock(rawText, seat.label, validLabels),
      });

      if (ctx.isCancelled()) return null;

      if (!outcome.ok) {
        ctx.emit({
          type: "council.seat.updated",
          seatId: seat.seatId,
          status: "done",
          threadId: outcome.threadId,
          absentReason: `Cross-check skipped: ${outcome.reason}`,
          at: ctx.clock(),
        });
        return null;
      }

      const now = ctx.clock();
      const record: CouncilCritiqueRecord = {
        seatId: seat.seatId,
        label: seat.label,
        round,
        rawText: outcome.rawText,
        block: outcome.value,
        at: now,
      };
      ctx.emit({ type: "council.critique.recorded", critique: record });
      ctx.emit({
        type: "council.seat.updated",
        seatId: seat.seatId,
        status: "done",
        threadId: outcome.threadId,
        absentReason: null,
        at: now,
      });
      return record;
    }),
  );

  return results.filter((entry): entry is CouncilCritiqueRecord => entry !== null);
}

async function runVerifierPhase(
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
      if (!parsed.ok && parsed.refused !== undefined) {
        // A repair that only drops a fix to get past the rule does not make the fix go away.
        const earlier = kept.refused?.block.requiredFixes ?? [];
        const requiredFixes = [...new Set([...earlier, ...parsed.refused.requiredFixes])];
        kept.refused = { rawText, block: { ...parsed.refused, passed: false, requiredFixes } };
      }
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

function failInsufficientVoices(ctx: RoundContext, answeredCount: number): void {
  const latest = ctx.getCouncil();
  const absentSeats = latest.seats.filter(
    (seat) => seat.role === "voice" && (seat.status === "absent" || seat.status === "failed"),
  );
  ctx.emit({
    type: "council.status",
    status: "failed",
    error: formatInsufficientVoicesError(answeredCount, absentSeats),
    at: ctx.clock(),
  });
}
