import type { z } from "zod";

import {
  CouncilAnswerBlockSchema,
  CouncilCritiqueBlockSchema,
  CouncilDecisionBlockSchema,
  CouncilPlanBlockSchema,
  CouncilVerificationBlockSchema,
  type CouncilAnswerBlock,
  type CouncilCritiqueBlock,
  type CouncilDecisionBlock,
  type CouncilPlanBlock,
  type CouncilVerificationBlock,
} from "./councilModel.js";
import { lastFencedBlock } from "./fencedBlocks.js";
import { readVerdictObjections, type VerdictObjections } from "./verdictObjections.js";
import { readVerdictStance } from "./verdictStance.js";

const VERIFICATION_TAGS = ["uriel-verification", "chorus-verification"];

/**
 * Extracts the last fenced JSON block matching any of `tags` from an agent reply.
 * Accepts both `uriel-*` and legacy `chorus-*` tags so prompts and replays stay compatible.
 */
function parseFencedBlock<T>(
  text: string,
  tags: readonly string[],
  schema: z.ZodType<T>,
): { ok: true; data: T } | { ok: false; error: string } {
  const found = lastFencedBlock(text, tags);
  if (found === null) {
    return { ok: false, error: `Missing fenced block \`\`\`${tags[0]}\`\`\`` };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(found.body);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Invalid JSON in ${tags[0]} block: ${msg}` };
  }
  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const detail =
      issue === undefined ? "invalid shape" : `${issue.path.join(".")}: ${issue.message}`;
    return { ok: false, error: `Invalid ${tags[0]} block (${detail})` };
  }
  return { ok: true, data: validated.data };
}

export function parseCouncilPlanBlock(
  text: string,
): { ok: true; data: CouncilPlanBlock } | { ok: false; error: string } {
  return parseFencedBlock(text, ["uriel-plan", "chorus-plan"], CouncilPlanBlockSchema);
}

export function parseCouncilAnswerBlock(
  text: string,
): { ok: true; data: CouncilAnswerBlock } | { ok: false; error: string } {
  return parseFencedBlock(text, ["uriel-answer", "chorus-answer"], CouncilAnswerBlockSchema);
}

export function parseCouncilCritiqueBlock(
  text: string,
  ownLabel: string,
  validLabels: readonly string[],
): { ok: true; data: CouncilCritiqueBlock } | { ok: false; error: string } {
  const result = parseFencedBlock(
    text,
    ["uriel-critique", "chorus-critique"],
    CouncilCritiqueBlockSchema,
  );
  if (!result.ok) return result;

  const problem = ballotProblem(result.data.ranking, ownLabel, validLabels);
  return problem === null ? result : { ok: false, error: problem };
}

/**
 * A ballot names every other answer exactly once. Anything else would let one voter carry more
 * weight than another: repeating a label adds its points again, leaving one out shrinks the rest.
 */
function ballotProblem(
  ranking: readonly string[],
  ownLabel: string,
  validLabels: readonly string[],
): string | null {
  const others = validLabels.filter((label) => label !== ownLabel);
  if (ranking.includes(ownLabel)) {
    return `Critique ranking must not include own label "${ownLabel}"`;
  }
  const unknown = ranking.find((label) => !others.includes(label));
  if (unknown !== undefined) return `Critique ranking referenced unknown label "${unknown}"`;
  const repeated = ranking.find((label, index) => ranking.indexOf(label) !== index);
  if (repeated !== undefined) return `Critique ranking lists "${repeated}" more than once`;
  const missing = others.filter((label) => !ranking.includes(label));
  if (missing.length > 0) {
    return `Critique ranking must list every other answer; missing ${missing.join(", ")}`;
  }
  return null;
}

/** What a verdict is held against: the answers it saw and the plan's acceptance checks. */
export interface VerdictExpectation {
  readonly labels: readonly string[];
  readonly acceptanceChecks: readonly string[];
  /** The round judged, so that words about an earlier one are not taken for this one's verdict. */
  readonly round?: number;
}

/**
 * A pass the rules refuse comes back as `refused`, so that the verdict is not lost with it. A reply
 * that is not taken also says what it held against a pass, in `objections`, or that nobody can tell
 * which way it went, in `unclear`.
 */
export function parseCouncilVerificationBlock(
  text: string,
  expected: VerdictExpectation,
):
  | { ok: true; data: CouncilVerificationBlock }
  | {
      ok: false;
      error: string;
      refused?: CouncilVerificationBlock;
      objections?: VerdictObjections;
      unclear?: true;
    } {
  const result = parseFencedBlock(text, VERIFICATION_TAGS, CouncilVerificationBlockSchema);
  const held = readVerdictObjections(text, VERIFICATION_TAGS, expected.round);
  const isUnclear =
    held === null && readVerdictStance(text, VERIFICATION_TAGS, expected.round) === "unclear";
  const reading = {
    ...(held === null ? {} : { objections: held }),
    ...(isUnclear ? { unclear: true as const } : {}),
  };
  if (!result.ok) return { ...result, ...reading };
  if (!result.data.passed) return result;
  const problem = passProblem(result.data, expected);
  return problem === null
    ? result
    : { ok: false, error: problem, refused: result.data, ...reading };
}

/** A pass ends the loop, so it has to show its work; a failing verdict is taken as it comes. */
function passProblem(block: CouncilVerificationBlock, expected: VerdictExpectation): string | null {
  const refuse = (reason: string) => `Verification cannot mark passed: true ${reason}`;
  if (block.checks.some((check) => !check.met)) {
    return refuse("while an acceptance check has met: false");
  }
  if (block.winningLabel === null || !expected.labels.includes(block.winningLabel)) {
    return refuse(`without a winningLabel that is one of ${expected.labels.join(", ")}`);
  }
  if (block.requiredFixes.some((fix) => fix.trim() !== "")) {
    return refuse("while requiredFixes is not empty");
  }
  const checked = new Set(block.checks.map((check) => check.check.trim().toLowerCase()));
  const needed = Math.max(1, expected.acceptanceChecks.length);
  if (checked.size < needed) {
    return refuse(
      expected.acceptanceChecks.length === 0
        ? "without at least one check"
        : `without one check for each of the ${needed} acceptance checks`,
    );
  }
  return null;
}

export function parseCouncilDecisionBlock(
  text: string,
): { ok: true; data: CouncilDecisionBlock } | { ok: false; error: string } {
  return parseFencedBlock(text, ["uriel-decision", "chorus-decision"], CouncilDecisionBlockSchema);
}
