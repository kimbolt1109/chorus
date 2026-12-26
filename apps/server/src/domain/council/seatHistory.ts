import type { CouncilAnswerRecord, CouncilSeat } from "@chorus/core";

import type { CouncilTurnRunner } from "./councilPorts.js";

/** Whether the seat's next turn continues a session that already holds what the seat wrote. */
export function holdsOwnAnswer(turnRunner: CouncilTurnRunner, seat: CouncilSeat): boolean {
  return seat.threadId !== null && turnRunner.canResume?.(seat.model) === true;
}

/**
 * Formats anonymous Round 1 positions so Round 2 debate voices can rebut without seeing model names.
 * A voice whose session holds its own answer is not sent it again.
 */
export function buildDebateRebuttalContext(
  baseContext: string | null,
  ownLabel: string,
  round1Answers: readonly CouncilAnswerRecord[],
  ownIsHeld: boolean,
): string {
  const rebuttalLines: string[] = [
    `## Round 1 Debate Positions (You are Voice ${ownLabel})`,
    "Rebut the opposing stance directly, address weaknesses raised against your own position, and refine your final argument.",
  ];
  if (ownIsHeld) rebuttalLines.push("Your own Round 1 answer is already in this conversation.");
  for (const answer of round1Answers) {
    if (ownIsHeld && answer.label === ownLabel) continue;
    rebuttalLines.push(
      "",
      `### Voice ${answer.label} (Round 1 — confidence: ${answer.block.confidence})`,
      `Position: ${answer.block.position}`,
      answer.rawText,
    );
  }
  const rebuttalSection = rebuttalLines.join("\n");
  if (baseContext !== null && baseContext.trim() !== "") {
    return `${baseContext.trim()}\n\n${rebuttalSection}`;
  }
  return rebuttalSection;
}
