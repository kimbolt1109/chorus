import type { z } from "zod";

import { LessonsBlockSchema } from "../playbook/playbookModel.js";
import {
  JudgeBlockSchema,
  TaskResultSchema,
  TeamPlanSchema,
  VerdictBlockSchema,
} from "./teamPlan.js";

export type TeamBlockTag =
  "chorus-plan" | "chorus-result" | "chorus-verdict" | "chorus-judge" | "chorus-lessons";

export const TEAM_BLOCK_SCHEMAS = {
  "chorus-plan": TeamPlanSchema,
  "chorus-result": TaskResultSchema,
  "chorus-verdict": VerdictBlockSchema,
  "chorus-judge": JudgeBlockSchema,
  "chorus-lessons": LessonsBlockSchema,
} as const satisfies Record<TeamBlockTag, z.ZodType>;

export type TeamBlockParse<T> =
  | { ok: true; value: T }
  /** `problems`: the single things that are wrong, when `reason` names more than one. */
  | { ok: false; reason: string; problems?: readonly string[] };

const MAX_REPORTED_ISSUES = 8;
const OPENING_FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

function infoStartsWithTag(info: string, tag: TeamBlockTag): boolean {
  if (!info.startsWith(tag)) return false;
  const next = info.charAt(tag.length);
  return next === "" || next === " " || next === "\t";
}

function closesFence(line: string, marker: string): boolean {
  const char = marker.charAt(0);
  const trimmed = line.trim();
  return trimmed.length >= marker.length && [...trimmed].every((c) => c === char);
}

/**
 * Content of the last closed fenced block whose info string starts with `tag`. Blocks nested in
 * another fence, and a block still open at the end of the text, are not returned.
 */
export function extractFencedBlock(text: string, tag: TeamBlockTag): string | null {
  const lines = text.split(/\r\n|\r|\n/);
  let found: string | null = null;
  let open: { marker: string; matches: boolean; body: string[] } | null = null;

  for (const line of lines) {
    if (open === null) {
      const opening = OPENING_FENCE.exec(line);
      const marker = opening?.[1];
      const info = (opening?.[2] ?? "").trim();
      const isInlineCode = marker?.startsWith("`") === true && info.includes("`");
      if (marker !== undefined && !isInlineCode) {
        open = { marker, matches: infoStartsWithTag(info, tag), body: [] };
      }
      continue;
    }
    if (closesFence(line, open.marker)) {
      if (open.matches) found = open.body.join("\n").trim();
      open = null;
    } else if (open.matches) {
      open.body.push(line);
    }
  }
  return found;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String).join(".");
  return `${path === "" ? "(root)" : path}: ${issue.message}`;
}

/** Extracts the last `tag` block from `text`, parses it as JSON and validates it with `schema`. */
export function parseTeamBlock<T>(
  text: string,
  tag: TeamBlockTag,
  schema: z.ZodType<T>,
): TeamBlockParse<T> {
  const body = extractFencedBlock(text, tag);
  if (body === null) return { ok: false, reason: `no \`\`\`${tag} block found` };

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `invalid JSON: ${message}` };
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(describeIssue);
    const shown = problems.slice(0, MAX_REPORTED_ISSUES).join("; ");
    return { ok: false, reason: `schema mismatch: ${shown}`, problems };
  }
  return { ok: true, value: parsed.data };
}

/** Follow-up message asking an agent to resend only the block it got wrong. */
export function buildRepairPrompt(tag: TeamBlockTag, reason: string): string {
  return [
    `Your previous reply did not contain a valid \`\`\`${tag} block.`,
    "",
    `Problem: ${reason}`,
    "",
    `Reply with ONLY the corrected \`\`\`${tag} fenced block: the opening fence, the JSON, the closing fence. No other text before or after it.`,
  ].join("\n");
}
