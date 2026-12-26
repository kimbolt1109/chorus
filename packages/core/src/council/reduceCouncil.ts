import type { Council, CouncilEvent } from "./councilModel.js";

/** Pure single-step transition for one CouncilEvent. */
export function applyCouncilEvent(state: Council | null, event: CouncilEvent): Council | null {
  if (event.type === "council.created") {
    return {
      ...event.council,
      seats: event.council.seats.map((seat) => ({ ...seat })),
      answers: [...event.council.answers],
      critiques: [...event.council.critiques],
      verifications: [...event.council.verifications],
    };
  }
  if (state === null) return null;

  switch (event.type) {
    case "council.status":
      return {
        ...state,
        status: event.status,
        round: event.round ?? state.round,
        error: event.error !== undefined ? event.error : state.error,
        updatedAt: event.at,
      };
    case "council.seat.updated":
      return {
        ...state,
        seats: state.seats.map((seat) =>
          seat.seatId === event.seatId
            ? {
                ...seat,
                status: event.status,
                threadId: event.threadId !== undefined ? event.threadId : seat.threadId,
                absentReason:
                  event.absentReason !== undefined ? event.absentReason : seat.absentReason,
              }
            : seat,
        ),
        updatedAt: event.at,
      };
    case "council.plan.recorded":
      return {
        ...state,
        plan: event.plan,
        updatedAt: event.at,
      };
    case "council.answer.recorded":
      return {
        ...state,
        answers: [
          ...state.answers.filter(
            (a) => !(a.seatId === event.answer.seatId && a.round === event.answer.round),
          ),
          event.answer,
        ],
        updatedAt: event.answer.at,
      };
    case "council.critique.recorded":
      return {
        ...state,
        critiques: [
          ...state.critiques.filter(
            (c) => !(c.seatId === event.critique.seatId && c.round === event.critique.round),
          ),
          event.critique,
        ],
        updatedAt: event.critique.at,
      };
    case "council.verification.recorded":
      return {
        ...state,
        verifications: [
          ...state.verifications.filter(
            (v) =>
              !(v.seatId === event.verification.seatId && v.round === event.verification.round),
          ),
          event.verification,
        ],
        updatedAt: event.verification.at,
      };
    case "council.decision.recorded":
      return {
        ...state,
        decision: event.decision,
        status: "decided",
        updatedAt: event.decision.at,
      };
    case "council.usage.recorded":
      return {
        ...state,
        usage: {
          inputTokens: (state.usage?.inputTokens ?? 0) + event.inputTokens,
          outputTokens: (state.usage?.outputTokens ?? 0) + event.outputTokens,
        },
        updatedAt: event.at,
      };
    case "council.followup.started":
      return {
        ...state,
        question: event.question,
        round: event.round,
        status: state.format === "fugu" ? "decomposing" : "answering",
        error: null,
        updatedAt: event.at,
      };
  }
}

/** Pure event reducer folding a CouncilEvent stream into current Council state (supports replay). */
export function reduceCouncil(events: readonly CouncilEvent[]): Council | null {
  let state: Council | null = null;
  for (const event of events) {
    state = applyCouncilEvent(state, event);
  }
  return state;
}

/**
 * The round a decided council is read as of: the one its chair decided on, which need not be the
 * latest. Null while it is still working, a follow-up included, and when it ended undecided.
 */
export function decidedRound(council: Council): number | null {
  return council.status === "decided" ? (council.decision?.round ?? null) : null;
}

/** Computes Borda ranking scores across anonymous critiques to find the highest-ranked voice label. */
export function rankCouncilVoices(council: Council, round = council.round): string[] {
  const scores = new Map<string, number>();
  const roundAnswers = council.answers.filter((a) => a.round === round);
  for (const answer of roundAnswers) {
    scores.set(answer.label, 0);
  }
  const roundCritiques = council.critiques.filter((c) => c.round === round);
  for (const critique of roundCritiques) {
    const n = critique.block.ranking.length;
    critique.block.ranking.forEach((label, idx) => {
      scores.set(label, (scores.get(label) ?? 0) + (n - idx));
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label]) => label);
}

/**
 * The verified round worth deciding on, counting from `fromRound`: one that passed, else the highest
 * score, the later one on a tie. Null when no round was scored.
 */
export function bestScoredRound(
  verifications: ReadonlyArray<{ round: number; block: { score: number; passed: boolean } }>,
  fromRound: number,
): number | null {
  const best = verifications
    .filter((verification) => verification.round >= fromRound)
    .sort(
      (a, b) =>
        Number(b.block.passed) - Number(a.block.passed) ||
        b.block.score - a.block.score ||
        b.round - a.round,
    )[0];
  return best?.round ?? null;
}
