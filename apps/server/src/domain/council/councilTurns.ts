import {
  NotFoundError,
  ValidationError,
  type CouncilAnswerRecord,
  type CouncilDecisionRecord,
  type CouncilFormat,
  type CouncilSeat,
  type Group,
  type GroupMember,
  type ModelRef,
} from "@chorus/core";

import type {
  CouncilModelResolver,
  CouncilTurnRunner,
  CreateCouncilInput,
  CreateCouncilVoiceSpec,
} from "./councilPorts.js";

const DEFAULT_DEBATE_LENS_PRO =
  "Proponent: argue forcefully in favor of the strongest affirmative approach and show how to make it succeed.";
const DEFAULT_DEBATE_LENS_CON =
  "Skeptic: argue forcefully for the strongest counter-position, expose hidden trade-offs, and surface failure modes.";
const MAX_REPAIR_REFERENCE_CHARS = 4000;
const DEFAULT_FALLBACK_VOICE_CAP = 5;

export interface MutableTokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export type StructuredCouncilTurnOutcome<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly rawText: string;
      readonly threadId: string | null;
    }
  | {
      readonly ok: false;
      readonly aborted: boolean;
      readonly reason: string;
      readonly threadId: string | null;
    };

export interface StructuredCouncilTurnOptions<T> {
  readonly turnRunner: CouncilTurnRunner;
  readonly councilId: string;
  readonly seat: CouncilSeat;
  readonly roleOverride?: CouncilSeat["role"];
  readonly projectId: string | null;
  readonly prompt: string;
  /** Omit to continue the seat's own session; null asks for a new one. */
  readonly threadId?: string | null;
  readonly signal?: AbortSignal;
  readonly usage: MutableTokenUsage;
  readonly tag: string;
  readonly exampleJson: string;
  readonly parse: (rawText: string) => { ok: true; data: T } | { ok: false; error: string };
}

/** A repair reply is only the block, so the words around the broken one are kept with it. */
function keepProse(first: string, repaired: string, tag: string): string {
  const kind = tag.slice(tag.indexOf("-") + 1);
  // Only a fence that starts its line opens a block: a sentence that names the tag does not.
  const broken = new RegExp(
    "^[ \\t]*```(?:uriel|chorus)-" + kind + "[ \\t]*\\r?\\n[\\s\\S]*?(?:```[ \\t]*$|(?![\\s\\S]))",
    "gim",
  );
  const prose = first.replace(broken, "").trim();
  return prose === "" ? repaired : `${prose}\n\n${repaired}`;
}

/** Runs one structured council turn with at most one repair retry if the fenced block is invalid. */
export async function runStructuredCouncilTurn<T>(
  options: StructuredCouncilTurnOptions<T>,
): Promise<StructuredCouncilTurnOutcome<T>> {
  const isAborted = (): boolean => options.signal?.aborted === true;
  let currentThreadId = options.threadId === undefined ? options.seat.threadId : options.threadId;

  const firstAttempt = await invokeSingleTurn(options, options.prompt, currentThreadId, isAborted);
  if (!firstAttempt.ok) return firstAttempt;
  currentThreadId = firstAttempt.threadId;

  const parsedFirst = options.parse(firstAttempt.rawText);
  if (parsedFirst.ok) {
    return {
      ok: true,
      value: parsedFirst.data,
      rawText: firstAttempt.rawText,
      threadId: currentThreadId,
    };
  }

  const repairPrompt = buildCouncilRepairPrompt(
    options.tag,
    parsedFirst.error,
    options.exampleJson,
    firstAttempt.rawText,
  );
  const repairAttempt = await invokeSingleTurn(options, repairPrompt, currentThreadId, isAborted);
  if (!repairAttempt.ok) {
    return repairAttempt.aborted
      ? repairAttempt
      : {
          ...repairAttempt,
          reason: `${parsedFirst.error} (repair failed: ${repairAttempt.reason})`,
        };
  }

  const parsedRepair = options.parse(repairAttempt.rawText);
  if (parsedRepair.ok) {
    return {
      ok: true,
      value: parsedRepair.data,
      rawText: keepProse(firstAttempt.rawText, repairAttempt.rawText, options.tag),
      threadId: repairAttempt.threadId,
    };
  }

  return {
    ok: false,
    aborted: false,
    reason: parsedRepair.error,
    threadId: repairAttempt.threadId,
  };
}

async function invokeSingleTurn<T>(
  options: StructuredCouncilTurnOptions<T>,
  prompt: string,
  threadId: string | null,
  isAborted: () => boolean,
): Promise<
  | { readonly ok: true; readonly rawText: string; readonly threadId: string | null }
  | {
      readonly ok: false;
      readonly aborted: boolean;
      readonly reason: string;
      readonly threadId: string | null;
    }
> {
  if (isAborted()) {
    return { ok: false, aborted: true, reason: "cancelled", threadId };
  }
  const role = options.roleOverride ?? options.seat.role;
  try {
    const result = await options.turnRunner.runTurn({
      councilId: options.councilId,
      seatId: options.seat.seatId,
      role,
      projectId: options.projectId,
      model: options.seat.model,
      prompt,
      threadId,
      signal: options.signal,
    });
    options.usage.inputTokens += Math.max(0, result.inputTokens);
    options.usage.outputTokens += Math.max(0, result.outputTokens);
    const nextThreadId = result.threadId ?? threadId;
    if (isAborted()) {
      return { ok: false, aborted: true, reason: "cancelled", threadId: nextThreadId };
    }
    return { ok: true, rawText: result.rawText, threadId: nextThreadId };
  } catch (error) {
    if (isAborted() || isAbortError(error)) {
      return { ok: false, aborted: true, reason: "cancelled", threadId };
    }
    return { ok: false, aborted: false, reason: describeError(error), threadId };
  }
}

/** Resolves validated voice, chair, thinker, and verifier seats from explicit overrides, group, or providers. */
export function resolveCouncilSeats(
  input: CreateCouncilInput,
  format: CouncilFormat,
  resolver?: CouncilModelResolver,
): { groupId: string | null; seats: CouncilSeat[] } {
  let group: Group | null = null;
  if (input.groupId !== undefined && input.groupId !== null) {
    group = resolver?.getGroup(input.groupId) ?? null;
    if (group === null) {
      throw new NotFoundError("Group", input.groupId);
    }
  } else if (input.voices === undefined) {
    group = resolver?.getDefaultGroup() ?? null;
  }

  const rawVoices = resolveVoiceSpecs(input, group, resolver);
  if (rawVoices.length < 2) {
    throw new ValidationError(
      format === "debate"
        ? "Debate requires at least 2 voice models"
        : "Council requires at least 2 voice models",
    );
  }

  const selectedVoices =
    format === "debate" ? ensureOpposingDebateLenses(rawVoices.slice(0, 2)) : rawVoices;

  const chairModel = resolveChairModel(input, group, selectedVoices);
  const thinkerModel = resolveThinkerModel(input, chairModel);
  const verifierModel = resolveVerifierModel(input, group, selectedVoices, chairModel);

  const seats: CouncilSeat[] = [];

  if (format === "fugu") {
    seats.push({
      seatId: "seat-thinker",
      label: "Thinker",
      role: "thinker",
      model: thinkerModel,
      lens: null,
      threadId: null,
      status: "pending",
      absentReason: null,
    });
  }

  selectedVoices.forEach((voice, index) => {
    const label = voiceLabelForIndex(index);
    seats.push({
      seatId: `seat-voice-${label.toLowerCase()}`,
      label,
      role: "voice",
      model: voice.model,
      lens: voice.lens ?? null,
      threadId: null,
      status: "pending",
      absentReason: null,
    });
  });

  if (format === "fugu") {
    seats.push({
      seatId: "seat-verifier",
      label: "Verifier",
      role: "verifier",
      model: verifierModel,
      lens: null,
      threadId: null,
      status: "pending",
      absentReason: null,
    });
  }

  seats.push({
    seatId: "seat-chair",
    label: "Chair",
    role: "chair",
    model: chairModel,
    lens: null,
    threadId: null,
    status: "pending",
    absentReason: null,
  });

  return { groupId: group?.id ?? input.groupId ?? null, seats };
}

function resolveVoiceSpecs(
  input: CreateCouncilInput,
  group: Group | null,
  resolver?: CouncilModelResolver,
): CreateCouncilVoiceSpec[] {
  if (input.voices !== undefined) {
    return input.voices.map((v) => ({ model: v.model, lens: v.lens ?? null }));
  }
  if (group !== null) {
    const voiceMembers = group.members.filter((member) => member.seats.includes("voice"));
    if (voiceMembers.length < 2) {
      throw new ValidationError(`Group "${group.name}" needs at least 2 voice members`);
    }
    return voiceMembers.map((member) => ({ model: member.ref, lens: member.lens ?? null }));
  }
  const available = resolver?.listAvailableModels() ?? [];
  return available.slice(0, DEFAULT_FALLBACK_VOICE_CAP).map((model) => ({ model, lens: null }));
}

function ensureOpposingDebateLenses(
  voices: readonly CreateCouncilVoiceSpec[],
): CreateCouncilVoiceSpec[] {
  const first = voices[0];
  const second = voices[1];
  if (first === undefined || second === undefined) return [...voices];
  const lensA = first.lens?.trim() ?? "";
  const lensB = second.lens?.trim() ?? "";
  if (lensA !== "" && lensB !== "" && lensA !== lensB) {
    return [
      { model: first.model, lens: lensA },
      { model: second.model, lens: lensB },
    ];
  }
  if (lensA !== "") {
    return [
      { model: first.model, lens: lensA },
      {
        model: second.model,
        lens: "Counter-lens: challenge the primary lens, surface edge cases, and defend the strongest alternative.",
      },
    ];
  }
  return [
    { model: first.model, lens: DEFAULT_DEBATE_LENS_PRO },
    { model: second.model, lens: DEFAULT_DEBATE_LENS_CON },
  ];
}

function resolveChairModel(
  input: CreateCouncilInput,
  group: Group | null,
  voices: readonly CreateCouncilVoiceSpec[],
): ModelRef {
  if (input.chair !== undefined) return input.chair;
  if (group !== null) {
    const lead =
      findMemberBySeat(group.members, "lead") ?? findMemberBySeat(group.members, "judge");
    if (lead !== undefined) return lead.ref;
    const firstMember = group.members[0];
    if (firstMember !== undefined) return firstMember.ref;
  }
  const firstVoice = voices[0];
  if (firstVoice !== undefined) return firstVoice.model;
  throw new ValidationError("Unable to resolve a chair model");
}

function resolveThinkerModel(input: CreateCouncilInput, chair: ModelRef): ModelRef {
  return input.thinker ?? chair;
}

function resolveVerifierModel(
  input: CreateCouncilInput,
  group: Group | null,
  voices: readonly CreateCouncilVoiceSpec[],
  chair: ModelRef,
): ModelRef {
  if (input.verifier !== undefined) return input.verifier;
  if (group !== null) {
    const crossReviewer = group.members.find(
      (member) =>
        (member.seats.includes("reviewer") || member.seats.includes("judge")) &&
        member.ref.profileId !== chair.profileId,
    );
    if (crossReviewer !== undefined) return crossReviewer.ref;
    const anyReviewer =
      findMemberBySeat(group.members, "reviewer") ?? findMemberBySeat(group.members, "judge");
    if (anyReviewer !== undefined) return anyReviewer.ref;
  }
  const crossVoice = voices.find((voice) => voice.model.profileId !== chair.profileId);
  if (crossVoice !== undefined) return crossVoice.model;
  return voices[1]?.model ?? chair;
}

function findMemberBySeat(
  members: readonly GroupMember[],
  seat: GroupMember["seats"][number],
): GroupMember | undefined {
  return members.find((member) => member.seats.includes(seat));
}

export function voiceLabelForIndex(index: number): string {
  if (index < 26) return String.fromCharCode(65 + index);
  const first = Math.floor(index / 26) - 1;
  const second = index % 26;
  return `${String.fromCharCode(65 + first)}${String.fromCharCode(65 + second)}`;
}

/** Formats anonymous Round 1 positions so Round 2 debate voices can rebut without seeing model names. */
export function buildDebateRebuttalContext(
  baseContext: string | null,
  ownLabel: string,
  round1Answers: readonly CouncilAnswerRecord[],
): string {
  const rebuttalLines: string[] = [
    `## Round 1 Debate Positions (You are Voice ${ownLabel})`,
    "Rebut the opposing stance directly, address weaknesses raised against your own position, and refine your final argument.",
  ];
  for (const answer of round1Answers) {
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

/** Summarizes what was asked and decided before, anonymously, for follow-up rounds. */
export function buildPreviousDecisionSummary(
  decision: CouncilDecisionRecord | null,
  earlierQuestions: readonly string[] = [],
): string | null {
  if (decision === null) return null;
  const { block } = decision;
  const parts: string[] = [
    ...[...new Set(earlierQuestions)].map((question) => `Earlier question: ${question}`),
    `Recommendation: ${block.recommendation} (agreement: ${block.agreement}, confidence: ${block.confidence})`,
  ];
  if (block.reasons.length > 0) {
    parts.push(`Reasons: ${block.reasons.join("; ")}`);
  }
  if (block.dissent.length > 0) {
    parts.push(`Dissent: ${block.dissent.map((d) => `Voice ${d.label}: ${d.point}`).join("; ")}`);
  }
  if (block.openQuestions.length > 0) {
    parts.push(`Open questions: ${block.openQuestions.join("; ")}`);
  }
  return parts.join("\n");
}

export function formatInsufficientVoicesError(
  answeredCount: number,
  absentSeats: readonly CouncilSeat[],
): string {
  const reasons = absentSeats
    .map((seat) => `${seat.label}: ${seat.absentReason ?? "failed"}`)
    .join("; ");
  const base = `Council requires at least 2 voice answers, got ${answeredCount}`;
  return reasons === "" ? base : `${base} (${reasons})`;
}

export function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function buildCouncilRepairPrompt(
  tag: string,
  errorReason: string,
  exampleJson: string,
  previousRawText: string,
): string {
  const trimmed = previousRawText.trim();
  const excerpt =
    trimmed.length > MAX_REPAIR_REFERENCE_CHARS
      ? trimmed.slice(trimmed.length - MAX_REPAIR_REFERENCE_CHARS)
      : trimmed;
  const lines = [
    `Your previous reply did not contain a valid \`\`\`${tag} block.`,
    "",
    `Problem: ${errorReason}`,
    "",
    `Reply with ONLY a single fenced \`\`\`${tag} JSON block matching this shape:`,
    `\`\`\`${tag}`,
    exampleJson,
    "```",
  ];
  if (excerpt.length > 0) {
    lines.push("", "Your previous reply for reference:", excerpt);
  }
  return lines.join("\n");
}
