import type {
  CouncilAnswerRecord,
  CouncilCritiqueRecord,
  CouncilFormat,
  CouncilPlanBlock,
  CouncilVerificationRecord,
} from "./councilModel.js";

/**
 * Prompt builders for Uriel's Council and Sakana Fugu multi-agent synthesis engine.
 * Invariant: Cross-check and Chair prompts NEVER include model names or provider names;
 * answers are identified strictly by anonymous letter labels ("A", "B", "C", ...).
 */

export function buildFuguDecomposePrompt(input: {
  question: string;
  context: string | null;
  voiceCount: number;
}): string {
  const sections = [
    "You are the Thinker in a multi-agent engineering council.",
    "Decompose the request below into clear subproblems, concrete acceptance checks, and distinct analytical lenses for parallel specialist solvers.",
    "",
    "## Request",
    input.question,
  ];
  if (input.context !== null && input.context.trim() !== "") {
    sections.push("", "## Context", input.context.trim());
  }
  sections.push(
    "",
    `Provide up to ${input.voiceCount} distinct lenses so parallel voices attack the problem from genuinely different angles.`,
    "",
    "End your response with a single fenced JSON block:",
    "```uriel-plan",
    '{"summary":"...","subproblems":["..."],"acceptanceChecks":["..."],"suggestedLenses":["..."]}',
    "```",
  );
  return sections.join("\n");
}

export function buildVoiceAnswerPrompt(input: {
  question: string;
  context: string | null;
  format: CouncilFormat;
  lens: string | null;
  plan: CouncilPlanBlock | null;
  previousFixes?: readonly string[];
  previousDecisionSummary?: string | null;
}): string {
  const sections = [
    "You are an independent voice in a multi-agent council.",
    "Answer independently and rigorously. Do not assume what other participants will say.",
  ];
  if (input.lens !== null && input.lens.trim() !== "") {
    sections.push(`Assigned analytical lens: ${input.lens.trim()}`);
  }
  if (input.format === "debate") {
    sections.push("Debate mode: argue your assigned lens forcefully and expose hidden trade-offs.");
  }
  sections.push("", "## Question", input.question);
  if (input.context !== null && input.context.trim() !== "") {
    sections.push("", "## Context", input.context.trim());
  }
  if (input.plan !== null) {
    sections.push(
      "",
      "## Problem Decomposition",
      input.plan.summary,
      "Subproblems:",
      ...input.plan.subproblems.map((item, idx) => `${idx + 1}. ${item}`),
    );
    if (input.plan.acceptanceChecks.length > 0) {
      sections.push(
        "Acceptance checks:",
        ...input.plan.acceptanceChecks.map((check, idx) => `${idx + 1}. ${check}`),
      );
    }
  }
  if (input.previousFixes !== undefined && input.previousFixes.length > 0) {
    sections.push(
      "",
      "## Verifier Findings to Fix in This Refinement Round",
      ...input.previousFixes.map((fix, idx) => `${idx + 1}. ${fix}`),
    );
  }
  sections.push(...previousDecisionSection(input.previousDecisionSummary));
  sections.push(
    "",
    "Write a thorough answer, then end with a single fenced JSON block:",
    "```uriel-answer",
    '{"position":"one-sentence stance","confidence":"low|medium|high","keyPoints":["..."]}',
    "```",
  );
  return sections.join("\n");
}

function previousDecisionSection(summary: string | null | undefined): string[] {
  const text = summary?.trim() ?? "";
  return text === "" ? [] : ["", "## Previous Council Decision", text];
}

/** Whoever judges an answer needs the background its author had. */
function contextSection(context: string | null | undefined): string[] {
  const text = context?.trim() ?? "";
  return text === "" ? [] : ["", "## Context", text];
}

/** What a voice believes after seeing the others, when the cross-check changed its mind. */
function revisedPositionLines(block: CouncilCritiqueRecord["block"]): string[] {
  const revised = block.revisedPosition?.trim() ?? "";
  return revised === "" ? [] : [`  - Revised position: ${revised}`];
}

/**
 * Builds the blind peer-review prompt. Strictly strips all model/provider identities;
 * only anonymous letter labels and written answers are shown.
 */
export function buildCrossCheckPrompt(input: {
  question: string;
  context?: string | null;
  ownLabel: string;
  ownAnswer: string;
  otherAnswers: ReadonlyArray<{ label: string; rawText: string; position: string }>;
}): string {
  const sections = [
    `You are Voice ${input.ownLabel} performing an anonymous peer cross-check.`,
    "Below are the OTHER participants' independent answers, labelled anonymously. Do not guess who wrote them; judge strictly on correctness, evidence, and trade-offs.",
    "",
    "## Original Question",
    input.question,
    ...contextSection(input.context),
    "",
    `## Your Own Answer (Voice ${input.ownLabel}, for reference only — exclude "${input.ownLabel}" from your ranking)`,
    input.ownAnswer,
    "",
    "## Other Answers to Critique & Rank",
  ];
  for (const other of input.otherAnswers) {
    if (other.label === input.ownLabel) continue;
    sections.push("", `### Answer ${other.label}`, `Position: ${other.position}`, other.rawText);
  }
  sections.push(
    "",
    `Rank ONLY the other answers (never include "${input.ownLabel}") from strongest to weakest, note each answer's strongest point and concrete problems, and state whether you changed your own position.`,
    "",
    "End with a single fenced JSON block:",
    "```uriel-critique",
    '{"ranking":["B","C"],"notes":[{"label":"B","strongest":"...","problems":["..."]}],"changedPosition":false,"revisedPosition":null}',
    "```",
  );
  return sections.join("\n");
}

export function buildVerifierPrompt(input: {
  question: string;
  context?: string | null;
  plan: CouncilPlanBlock | null;
  answers: ReadonlyArray<Pick<CouncilAnswerRecord, "label" | "rawText" | "block">>;
  critiques: ReadonlyArray<Pick<CouncilCritiqueRecord, "label" | "block">>;
}): string {
  const sections = [
    "You are the Verifier in a Sakana Fugu multi-agent verification loop.",
    "Check every candidate answer and peer critique against the acceptance checks. Be strict: mark passed: true ONLY if every check is genuinely met with concrete evidence.",
    "",
    "## Request",
    input.question,
    ...contextSection(input.context),
  ];
  if (input.plan !== null && input.plan.acceptanceChecks.length > 0) {
    sections.push(
      "",
      "## Acceptance Checks",
      ...input.plan.acceptanceChecks.map((check, idx) => `${idx + 1}. ${check}`),
    );
  }
  sections.push("", "## Candidate Answers (Anonymous)");
  for (const answer of input.answers) {
    sections.push("", `### Answer ${answer.label}`, answer.rawText);
  }
  if (input.critiques.length > 0) {
    sections.push("", "## Peer Critiques (Anonymous)");
    for (const critique of input.critiques) {
      sections.push(
        `- Voice ${critique.label} ranked: ${critique.block.ranking.join(" > ") || "(none)"}`,
        ...revisedPositionLines(critique.block),
      );
      for (const note of critique.block.notes) {
        sections.push(
          `  - On ${note.label}: strongest="${note.strongest}"; problems=${JSON.stringify(note.problems)}`,
        );
      }
    }
  }
  sections.push(
    "",
    "End with a single fenced JSON block:",
    "```uriel-verification",
    '{"passed":true,"winningLabel":"A","score":92,"checks":[{"check":"...","met":true,"evidence":"..."}],"requiredFixes":[]}',
    "```",
  );
  return sections.join("\n");
}

export function buildChairDecisionPrompt(input: {
  question: string;
  context?: string | null;
  format: CouncilFormat;
  plan: CouncilPlanBlock | null;
  answers: ReadonlyArray<Pick<CouncilAnswerRecord, "label" | "rawText" | "block">>;
  critiques: ReadonlyArray<Pick<CouncilCritiqueRecord, "label" | "block">>;
  verifications: ReadonlyArray<Pick<CouncilVerificationRecord, "round" | "block">>;
  previousDecisionSummary?: string | null;
}): string {
  const sections = [
    "You are the Chair synthesizing the final decision for Uriel's council.",
    "All participants below are anonymous (A, B, C, ...). Synthesize the strongest, verified recommendation and preserve real dissent honestly rather than smoothing it away.",
    "",
    "## Question",
    input.question,
    ...contextSection(input.context),
    ...previousDecisionSection(input.previousDecisionSummary),
    "",
    `## Format: ${input.format}`,
  ];
  if (input.plan !== null) {
    sections.push("", "## Decomposition", input.plan.summary);
  }
  sections.push("", "## Answers");
  for (const answer of input.answers) {
    sections.push(
      "",
      `### Answer ${answer.label} (confidence: ${answer.block.confidence})`,
      `Position: ${answer.block.position}`,
      answer.rawText,
    );
  }
  if (input.critiques.length > 0) {
    sections.push("", "## Anonymous Cross-Check Critiques");
    for (const critique of input.critiques) {
      sections.push(
        `- Voice ${critique.label}: ranking=[${critique.block.ranking.join(", ")}], changedPosition=${critique.block.changedPosition}`,
        ...revisedPositionLines(critique.block),
      );
      for (const note of critique.block.notes) {
        sections.push(
          `  - On ${note.label}: strongest="${note.strongest}"; problems=${JSON.stringify(note.problems)}`,
        );
      }
    }
  }
  if (input.verifications.length > 0) {
    sections.push("", "## Verification Results");
    for (const v of input.verifications) {
      sections.push(
        `- Round ${v.round}: passed=${v.block.passed}, score=${v.block.score}, winningLabel=${v.block.winningLabel ?? "none"}`,
      );
      if (v.block.requiredFixes.length > 0) {
        sections.push(`  - Open issues: ${v.block.requiredFixes.join("; ")}`);
      }
    }
  }
  sections.push(
    "",
    "Write a clear, actionable synthesis, then end with a single fenced JSON block:",
    "```uriel-decision",
    '{"recommendation":"...","reasons":["..."],"agreement":"unanimous|majority|split","dissent":[{"label":"B","point":"..."}],"confidence":"low|medium|high","openQuestions":[],"nextSteps":["..."]}',
    "```",
  );
  return sections.join("\n");
}
