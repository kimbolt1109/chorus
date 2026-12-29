import {
  buildCrossCheckPrompt,
  critiqueExample,
  parseCouncilCritiqueBlock,
  type CouncilAnswerRecord,
  type CouncilCritiqueRecord,
} from "@chorus/core";

import { runStructuredCouncilTurn } from "./councilTurns.js";
import { orderForReader } from "./readerOrder.js";
import type { RoundContext } from "./roundContext.js";
import { holdsOwnAnswer } from "./seatHistory.js";

/** Has every voice that answered this round rank the others, without knowing who they are. */
export async function runCrossCheckRound(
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

      const promptFor = (ownIsHeld: boolean): string =>
        buildCrossCheckPrompt({
          question: council.question,
          context: council.context,
          ownLabel: seat.label,
          ownAnswer: ownIsHeld ? null : ownAnswer.rawText,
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
        prompt: promptFor(holdsOwnAnswer(ctx.turnRunner, seat)),
        promptWithoutSession: promptFor(false),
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
