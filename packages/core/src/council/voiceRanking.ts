import type { Council } from "./councilModel.js";

export interface VoiceScore {
  readonly label: string;
  /** Points per ballot the voice appears on; null when nobody ranked it. */
  readonly score: number | null;
}

interface Ballot {
  readonly block: { readonly ranking: readonly string[] };
}

/**
 * Orders the voices of one round by the ballots of the others, best first and without leaving any
 * out. The first of m places gives m points and the last gives 1. A voice never ranks itself, so
 * the points are read per ballot: added up, a voice whose own ballot was lost would lead for having
 * been ranked once more than the rest. `winningLabel` is the verifier's pick and settles a tie.
 */
export function scoreVoices(
  labels: readonly string[],
  ballots: readonly Ballot[],
  winningLabel: string | null = null,
): VoiceScore[] {
  const scoreOf = (label: string): number | null => {
    const points = ballots.flatMap(({ block: { ranking } }) => {
      const place = ranking.indexOf(label);
      return place === -1 ? [] : [ranking.length - place];
    });
    if (points.length === 0) return null;
    return points.reduce((sum, point) => sum + point, 0) / points.length;
  };
  return labels
    .map((label) => ({ label, score: scoreOf(label) }))
    .sort(
      (a, b) =>
        (b.score ?? 0) - (a.score ?? 0) ||
        Number(b.label === winningLabel) - Number(a.label === winningLabel) ||
        a.label.localeCompare(b.label),
    );
}

/** The scores of the voices that answered `round`, with that round's own ballots and verdict. */
export function scoreCouncilVoices(council: Council, round = council.round): VoiceScore[] {
  return scoreVoices(
    council.answers.filter((answer) => answer.round === round).map((answer) => answer.label),
    council.critiques.filter((critique) => critique.round === round),
    council.verifications.find((entry) => entry.round === round)?.block.winningLabel ?? null,
  );
}

/** The labels of the voices that answered `round`, best first: every one of them, ties included. */
export function rankCouncilVoices(council: Council, round = council.round): string[] {
  return scoreCouncilVoices(council, round).map((voice) => voice.label);
}

/**
 * A ranking as it is shown, such as "A = B > C", without the voices nobody ranked. Null when it
 * would say nothing: with two answers every ballot is forced, and all may be level.
 */
export function describeRanking(scores: readonly VoiceScore[]): string | null {
  if (scores.length < 3) return null;
  const ranked = scores.filter((voice) => voice.score !== null);
  const places = [...new Set(ranked.map((voice) => voice.score))];
  if (places.length < 2) return null;
  return places
    .map((score) =>
      ranked
        .filter((voice) => voice.score === score)
        .map((voice) => voice.label)
        .join(" = "),
    )
    .join(" > ");
}
