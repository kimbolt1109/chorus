import {
  buildReflectPrompt,
  buildRepairPrompt,
  LessonsBlockSchema,
  parseTeamBlock,
  type KnownLesson,
  type LessonsBlock,
  type ModelRef,
  type RunEvidence,
} from "@chorus/core";

import type { CouncilTurnRunner } from "@/domain/council/councilPorts.js";

export interface ReflectionTurn {
  readonly block: LessonsBlock;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Asks one model what a finished run teaches. The turn is read-only and runs in an empty scratch
 * folder, not in the project: everything it may use is in the prompt.
 */
export async function reflectOnRun(input: {
  readonly turns: CouncilTurnRunner;
  readonly reflectionId: string;
  readonly model: ModelRef;
  readonly evidence: RunEvidence;
  readonly known: readonly KnownLesson[];
  readonly signal: AbortSignal;
}): Promise<ReflectionTurn> {
  const prompt = buildReflectPrompt({ evidence: input.evidence, known: input.known });
  const usage = { inputTokens: 0, outputTokens: 0 };
  const ask = async (text: string) => {
    const reply = await input.turns.runTurn({
      councilId: input.reflectionId,
      seatId: "playbook",
      role: "thinker",
      projectId: null,
      model: input.model,
      prompt: text,
      signal: input.signal,
    });
    usage.inputTokens += reply.inputTokens;
    usage.outputTokens += reply.outputTokens;
    return parseTeamBlock(reply.rawText, "chorus-lessons", LessonsBlockSchema);
  };

  const first = await ask(prompt);
  if (first.ok) return { block: first.value, ...usage };
  // A second turn may be a fresh session, so it gets the whole question again.
  const second = await ask(`${prompt}\n\n${buildRepairPrompt("chorus-lessons", first.reason)}`);
  if (second.ok) return { block: second.value, ...usage };
  throw new Error(`The model did not answer in the expected format: ${second.reason}`);
}
