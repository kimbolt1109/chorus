import { lastFencedBlock } from "./fencedBlocks.js";

export type VerdictStance = "pass" | "fail" | "unclear";

const FIELD_FALSE = /\bpassed\b["'`*]*\s*[:=]\s*["'`*]*false\b/i;
/** Only as a JSON field: a sentence such as "mark passed: true only if" is the instruction. */
const FIELD_TRUE = /["']passed["']\s*:\s*["']?true\b/i;

const ROUND_FAILS = [
  /\b(?:round|verdict|verification|result)\b[\s\d:=*_"-]*(?:(?:is|has|does|did|must|clearly|therefore)\s+)*(?:fail(?:s|ed)?\b|(?:not|cannot)\s+pass)/i,
  /\b(?:fail|failing|reject|rejecting|(?:cannot|can't|do not|don't|not)\s+pass(?:ing)?)\s+(?:this|the)\s+(?:round|verdict)\b/i,
  /\b(?:neither|no|none of the)\s+(?:candidate\s+)?answers?\s+(?:pass(?:es)?|meets?)\b/i,
];
const CONDITION = /\b(?:if|unless|whether|would)\b/i;
const FAILURE_DENIED = /(?:\b(?:no|not|never|nothing)|n't)\s+(?:\w+\s+){0,3}(?:fail|reject)/i;

/**
 * Which way a verifier's reply goes when its block cannot be used, from its `passed` field and its
 * own words. "unclear" whenever they say nothing or contradict each other: a verdict is not guessed.
 */
export function readVerdictStance(text: string, tags: readonly string[]): VerdictStance {
  const block = lastFencedBlock(text, tags);
  const body = block?.body ?? text;
  const prose = block === null ? text : text.slice(0, block.start) + text.slice(block.end);
  const fails = FIELD_FALSE.test(body) || prose.split(/[.!?;\n]+/).some(saysTheRoundFails);
  const passes = FIELD_TRUE.test(body);
  if (fails === passes) return "unclear";
  return fails ? "fail" : "pass";
}

function saysTheRoundFails(sentence: string): boolean {
  return (
    ROUND_FAILS.some((pattern) => pattern.test(sentence)) &&
    !CONDITION.test(sentence) &&
    !FAILURE_DENIED.test(sentence)
  );
}
