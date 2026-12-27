import type { CouncilDecisionRecord, CouncilEvent } from "@chorus/core";

const SHORT_CHARS = 200;

export interface AskedQuestion {
  readonly question: string;
  /** Null when the council stopped before it decided. */
  readonly decision: CouncilDecisionRecord | null;
}

/** Every question a council was asked, oldest first, with what it decided on each. */
export function askedQuestions(events: readonly CouncilEvent[]): AskedQuestion[] {
  const asked: AskedQuestion[] = [];
  for (const event of events) {
    if (event.type === "council.created") {
      asked.push({ question: event.council.question, decision: null });
    } else if (event.type === "council.followup.started") {
      asked.push({ question: event.question, decision: null });
    } else if (event.type === "council.decision.recorded") {
      const latest = asked.pop();
      if (latest !== undefined) asked.push({ ...latest, decision: event.decision });
    }
  }
  return asked;
}

/**
 * What was asked and decided before, anonymously, for a follow-up round: the newest decision in full
 * and one line for each older one. Null when nothing was decided.
 */
export function buildPreviousDecisionSummary(asked: readonly AskedQuestion[]): string | null {
  const newest = asked.findLastIndex((entry) => entry.decision !== null);
  if (newest === -1) return null;
  return asked.flatMap((entry, index) => describeQuestion(entry, index, newest)).join("\n");
}

function describeQuestion(entry: AskedQuestion, index: number, newest: number): string[] {
  // The first question sets the subject and the newest ones are what is being followed up on.
  const whole = index === 0 || index >= newest;
  const question = `Earlier question: ${whole ? entry.question : shorten(entry.question)}`;
  const block = entry.decision?.block;
  if (block === undefined) {
    return [question, "Not answered: the council stopped before it decided."];
  }
  if (index !== newest) return [question, `Recommendation: ${shorten(block.recommendation)}`];

  const lines = [
    question,
    `Recommendation: ${block.recommendation} (agreement: ${block.agreement}, confidence: ${block.confidence})`,
  ];
  if (block.reasons.length > 0) lines.push(`Reasons: ${block.reasons.join("; ")}`);
  if (block.dissent.length > 0) {
    lines.push(`Dissent: ${block.dissent.map((d) => `Voice ${d.label}: ${d.point}`).join("; ")}`);
  }
  if (block.openQuestions.length > 0) {
    lines.push(`Open questions: ${block.openQuestions.join("; ")}`);
  }
  return lines;
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= SHORT_CHARS) return line;
  // A cut must not leave half of a surrogate pair: some providers refuse the whole request for it.
  return `${line.slice(0, SHORT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
