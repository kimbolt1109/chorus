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

/**
 * Extracts the last fenced JSON block matching any of `tags` from an agent reply.
 * Accepts both `uriel-*` and legacy `chorus-*` tags so prompts and replays stay compatible.
 */
function parseFencedBlock<T>(
  text: string,
  tags: readonly string[],
  schema: z.ZodType<T>,
): { ok: true; data: T } | { ok: false; error: string } {
  const tagGroup = tags.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  // The closing fence starts a line or ends one. A fence quoted inside a JSON value does neither:
  // the value's closing quote follows it, and a string cannot hold a raw newline.
  const pattern = new RegExp(
    "```(?:" +
      tagGroup +
      ")\\s*\\r?\\n([\\s\\S]*?)(?:\\r?\\n[ \\t]*```|```(?=[ \\t]*(?:\\r?\\n|$)))",
    "gi",
  );
  let lastMatch: string | null = null;
  for (const match of text.matchAll(pattern)) {
    const body = match[1];
    if (body !== undefined) lastMatch = body.trim();
  }
  if (lastMatch === null) {
    return { ok: false, error: `Missing fenced block \`\`\`${tags[0]}\`\`\`` };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(lastMatch);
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

  // Strip own label if a model accidentally ranked itself, and verify labels exist.
  const allowed = new Set(validLabels.filter((label) => label !== ownLabel));
  const filteredRanking = result.data.ranking.filter((label) => allowed.has(label));
  if (result.data.ranking.includes(ownLabel)) {
    return { ok: false, error: `Critique ranking must not include own label "${ownLabel}"` };
  }
  const unknown = result.data.ranking.find((label) => !allowed.has(label));
  if (unknown !== undefined) {
    return { ok: false, error: `Critique ranking referenced unknown label "${unknown}"` };
  }
  return { ok: true, data: { ...result.data, ranking: filteredRanking } };
}

export function parseCouncilVerificationBlock(
  text: string,
): { ok: true; data: CouncilVerificationBlock } | { ok: false; error: string } {
  const result = parseFencedBlock(
    text,
    ["uriel-verification", "chorus-verification"],
    CouncilVerificationBlockSchema,
  );
  if (!result.ok) return result;
  if (result.data.passed && result.data.checks.some((c) => !c.met)) {
    return {
      ok: false,
      error: "Verification cannot mark passed: true while an acceptance check has met: false",
    };
  }
  return result;
}

export function parseCouncilDecisionBlock(
  text: string,
): { ok: true; data: CouncilDecisionBlock } | { ok: false; error: string } {
  return parseFencedBlock(text, ["uriel-decision", "chorus-decision"], CouncilDecisionBlockSchema);
}
