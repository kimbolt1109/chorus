import { lastFencedBlock } from "./fencedBlocks.js";
import { readVerdictStance } from "./verdictStance.js";

/** What a verifier's reply holds against a pass, read even where the block does not fit its shape. */
export interface VerdictObjections {
  requiredFixes: string[];
  /** The checks it called unmet; "" for one whose name could not be read. */
  unmetChecks: string[];
  /** The score it gave, 0 to 100; null when none could be read. */
  score: number | null;
}

type Objections = Omit<VerdictObjections, "score">;

const UNMET = /"met"\s*:\s*"?false\b/i;
const FLAT_OBJECT = /\{[^{}]*\}/g;
const CHECK_NAME = /"check"\s*:\s*"((?:[^"\\]|\\.)*)"/;
const FIX_LIST = /"requiredFixes"\s*:\s*\[((?:\s*"(?:[^"\\]|\\.)*"\s*,?)*)/;
const MAX_WORDS_CHARS = 1_000;
const QUOTED = /"((?:[^"\\]|\\.)*)"/g;
/** As a field or a line of its own: a sentence can name the score of an earlier round. */
const SCORE = /(?:^[ \t#>*-]*|[{,]\s*)["'`*]*score["'`*]*\s*[:=]\s*["'`*]*(\d+(?:\.\d+)?)/im;

/**
 * Null when the reply holds nothing against a pass. One that fails the round without naming a fix or
 * a check is held with its own words as the fix, so that the next round learns why.
 */
export function readVerdictObjections(
  text: string,
  tags: readonly string[],
  round?: number,
): VerdictObjections | null {
  // A reply fenced under another tag, or not at all, is searched whole.
  const body = lastFencedBlock(text, tags)?.body ?? text;
  const held = fromJson(body) ?? fromText(body);
  const score = readScore(body);
  if (held.requiredFixes.length > 0 || held.unmetChecks.length > 0) return { ...held, score };
  if (readVerdictStance(text, tags, round) !== "fail") return null;
  return { requiredFixes: ownWords(text), unmetChecks: [], score };
}

function readScore(body: string): number | null {
  const score = SCORE.exec(body)?.[1];
  return score === undefined ? null : Math.min(100, Math.round(Number(score)));
}

function ownWords(text: string): string[] {
  const words = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/\{[\s\S]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return words === "" ? [] : [words.slice(0, MAX_WORDS_CHARS).replace(/[\uD800-\uDBFF]$/, "")];
}

function fromJson(body: string): Objections | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { requiredFixes, checks } = value as { requiredFixes?: unknown; checks?: unknown };
  return {
    // A fix written as a single string, or as an object, is still a fix.
    requiredFixes: [requiredFixes].flat().flatMap((fix) => {
      if (fix === undefined || fix === null || fix === false) return [];
      const words = typeof fix === "string" ? fix : JSON.stringify(fix);
      return words.trim() === "" ? [] : [words];
    }),
    unmetChecks: [checks].flat().flatMap((entry) => {
      const { check, met } = (entry ?? {}) as { check?: unknown; met?: unknown };
      if (met !== false && met !== "false") return [];
      return [typeof check === "string" ? check : ""];
    }),
  };
}

/** For a block that is not JSON, such as one with a comma too many. */
function fromText(body: string): Objections {
  const list = FIX_LIST.exec(body)?.[1] ?? "";
  const unmetChecks = [...body.matchAll(FLAT_OBJECT)]
    .filter(([entry]) => UNMET.test(entry))
    .map(([entry]) => CHECK_NAME.exec(entry)?.[1] ?? "");
  // A check with braces in its words is missed above and still counts.
  if (unmetChecks.length === 0 && UNMET.test(body)) unmetChecks.push("");
  const requiredFixes = [...list.matchAll(QUOTED)].map((match) => match[1] ?? "");
  return { requiredFixes: requiredFixes.filter((fix) => fix.trim() !== ""), unmetChecks };
}
