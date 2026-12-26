import {
  decidedRound,
  type Council,
  type CouncilAnswerRecord,
  type CouncilCritiqueRecord,
  type CouncilFormat,
  type CouncilSeat,
  type CouncilStatus,
  type CouncilSummary,
  type CouncilVerificationRecord,
  type ModelRef,
  type ProviderEntry,
} from "@chorus/core";

/** How often a running council is read again. */
export const COUNCIL_POLL_MS = 1500;

export const FORMAT_LABELS: Record<CouncilFormat, string> = {
  quick_poll: "Quick poll",
  council: "Council",
  debate: "Debate",
  fugu: "Fugu",
};

export const FORMAT_HINTS: Record<CouncilFormat, string> = {
  quick_poll: "Each voice answers alone, then the chair sums up where they agree.",
  council: "Blind answers, an anonymous cross-check, then the chair decides.",
  debate: "Two voices argue opposite sides for two rounds, then the chair decides.",
  fugu: "Splits the question, collects blind answers, cross-checks them, verifies the best one, then the chair decides.",
};

export const FORMAT_ORDER: readonly CouncilFormat[] = ["quick_poll", "council", "debate", "fugu"];

export function isSettled(status: CouncilStatus): boolean {
  return status === "decided" || status === "failed" || status === "cancelled";
}

export type Tone = "plain" | "blue" | "ok" | "warn" | "bad";

export interface Chip {
  text: string;
  tone: Tone;
}

export function statusChip(status: CouncilStatus): Chip {
  switch (status) {
    case "decided":
      return { text: "Decided", tone: "ok" };
    case "failed":
      return { text: "Failed", tone: "bad" };
    case "cancelled":
      return { text: "Cancelled", tone: "plain" };
    case "decomposing":
      return { text: "Planning", tone: "blue" };
    case "answering":
      return { text: "Answering", tone: "blue" };
    case "cross_checking":
      return { text: "Cross-checking", tone: "blue" };
    case "verifying":
      return { text: "Verifying", tone: "blue" };
    case "deciding":
      return { text: "Deciding", tone: "blue" };
  }
}

/** The title of a council: its question up to the first sentence, at most 90 characters. */
export function councilTitle(question: string): string {
  const flat = question.trim().replace(/\s+/g, " ");
  const sentence = /^(.+?[.?!])(?:\s|$)/.exec(flat)?.[1] ?? flat;
  const text = sentence.length <= 90 ? sentence : flat;
  const cut = text.length <= 90 ? text : `${text.slice(0, 89).replace(/\s+\S*$/, "")}…`;
  return cut.replace(/\.$/, "");
}

/** True when the title already says the whole question, so the head need not repeat it. */
export function titleCoversQuestion(question: string): boolean {
  const strip = (value: string) =>
    value
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[.?!…]+$/, "");
  return strip(councilTitle(question)) === strip(question);
}

// ---------------------------------------------------------------------------------------------
// Names and voices
// ---------------------------------------------------------------------------------------------

/** "claude-opus-5.5" reads "Claude Opus 5.5"; a label the provider gave is kept as it is. */
export function prettyModel(id: string): string {
  return id
    .split(/[-_]+/)
    .filter((part) => part !== "")
    .map((part) => (/^[a-z]/.test(part) ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export function modelLabel(ref: ModelRef, providers: readonly ProviderEntry[]): string {
  const listed = providers
    .find((entry) => entry.profile.id === ref.profileId)
    ?.status?.models.find((model) => model.id === ref.model);
  if (listed === undefined) return prettyModel(ref.model);
  return listed.label === "" || listed.label === listed.id ? prettyModel(listed.id) : listed.label;
}

export function seatHeading(seat: CouncilSeat): string {
  switch (seat.role) {
    case "voice":
      return `Voice ${seat.label}`;
    case "thinker":
      return "Thinker";
    case "verifier":
      return "Verifier";
    case "chair":
      return "Chair";
  }
}

export function sameModel(a: ModelRef, b: ModelRef): boolean {
  return a.profileId === b.profileId && a.model === b.model;
}

/**
 * The seats the room shows. A thinker that is the chair's own model and has nothing to say is
 * left out, since the chair cell already names that model; once it works or fails it shows.
 */
export function visibleSeats(council: Council): CouncilSeat[] {
  const chair = council.seats.find((seat) => seat.role === "chair");
  return council.seats.filter(
    (seat) =>
      !(
        seat.role === "thinker" &&
        chair !== undefined &&
        sameModel(seat.model, chair.model) &&
        (seat.status === "done" || seat.status === "pending")
      ),
  );
}

export function voiceSeat(council: Council, label: string): CouncilSeat | undefined {
  return council.seats.find((seat) => seat.role === "voice" && seat.label === label);
}

export function voiceCount(council: Pick<CouncilSummary, "seats">): number {
  return council.seats.filter((seat) => seat.role === "voice").length;
}

// ---------------------------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------------------------

export type StageId = "answers" | "cross_check" | "verification" | "decision";
export type StageState = "done" | "current" | "pending";

const STAGE_LABELS: Record<StageId, string> = {
  answers: "Answers",
  cross_check: "Cross-check",
  verification: "Verification",
  decision: "Decision",
};

const STAGES_BY_FORMAT: Record<CouncilFormat, readonly StageId[]> = {
  quick_poll: ["answers", "decision"],
  council: ["answers", "cross_check", "decision"],
  debate: ["answers", "decision"],
  fugu: ["answers", "cross_check", "verification", "decision"],
};

function currentStage(status: CouncilStatus): StageId | null {
  switch (status) {
    case "decomposing":
    case "answering":
      return "answers";
    case "cross_checking":
      return "cross_check";
    case "verifying":
      return "verification";
    case "deciding":
      return "decision";
    default:
      return null;
  }
}

export function stagesFor(council: Council): { id: StageId; label: string; state: StageState }[] {
  const ids = STAGES_BY_FORMAT[council.format];
  const current = currentStage(council.status);
  const currentIndex = current === null ? -1 : ids.indexOf(current);
  const reached: Record<StageId, boolean> = {
    answers: council.answers.length > 0,
    cross_check: council.critiques.length > 0,
    verification: council.verifications.length > 0,
    decision: council.decision !== null,
  };
  return ids.map((id, index) => {
    let state: StageState;
    if (council.status === "decided") state = "done";
    else if (current === null) state = reached[id] ? "done" : "pending";
    else if (currentIndex === -1) state = "pending";
    else state = index < currentIndex ? "done" : index === currentIndex ? "current" : "pending";
    return { id, label: STAGE_LABELS[id], state };
  });
}

// ---------------------------------------------------------------------------------------------
// Records of the current round
// ---------------------------------------------------------------------------------------------

function latestPerSeat<T extends { seatId: string; round: number }>(records: readonly T[]): T[] {
  const byseat = new Map<string, T>();
  for (const record of records) {
    const kept = byseat.get(record.seatId);
    if (kept === undefined || record.round >= kept.round) byseat.set(record.seatId, record);
  }
  return [...byseat.values()];
}

export function latestAnswers(council: Council): CouncilAnswerRecord[] {
  return latestPerSeat(council.answers).sort((a, b) => a.label.localeCompare(b.label));
}

export function latestCritiques(council: Council): CouncilCritiqueRecord[] {
  return latestPerSeat(council.critiques).sort((a, b) => a.label.localeCompare(b.label));
}

export function latestVerification(council: Council): CouncilVerificationRecord | null {
  return council.verifications.reduce<CouncilVerificationRecord | null>(
    (kept, record) => (kept === null || record.round >= kept.round ? record : kept),
    null,
  );
}

/**
 * A decided council as its chair read it: the records of the round it decided on, which need not
 * be the latest one. A council still working, a follow-up included, is read as it stands.
 */
export function asDecided(council: Council): Council {
  const round = decidedRound(council);
  if (round === null) return council;
  // A debate's chair reads the rebuttals beside the openings; every other chair reads one round.
  const first = council.format === "debate" ? round - 1 : round;
  return {
    ...council,
    answers: council.answers.filter((answer) => answer.round >= first && answer.round <= round),
    // Only that round's own rankings and verdict: one nobody could check has none.
    critiques: council.critiques.filter((critique) => critique.round === round),
    verifications: council.verifications.filter((verification) => verification.round === round),
  };
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth"];

function ordinal(index: number): string {
  return ORDINALS[index] ?? `${index + 1}th`;
}

/** "Ranked first by 1, second by 1": how the other voices placed this answer. */
export function rankSummary(
  label: string,
  critiques: readonly CouncilCritiqueRecord[],
): string | null {
  const places = new Map<number, number>();
  for (const critique of critiques) {
    const place = critique.block.ranking.indexOf(label);
    if (place >= 0) places.set(place, (places.get(place) ?? 0) + 1);
  }
  const parts = [...places.entries()]
    .sort(([a], [b]) => a - b)
    .map(([place, count]) => `${ordinal(place)} by ${count}`);
  return parts.length === 0 ? null : `Ranked ${parts.join(", ")}`;
}

/** The answer most voices ranked first, or null before the cross-check has any ranking. */
export function leadingLabel(critiques: readonly CouncilCritiqueRecord[]): string | null {
  const firsts = new Map<string, number>();
  for (const critique of critiques) {
    const first = critique.block.ranking[0];
    if (first !== undefined) firsts.set(first, (firsts.get(first) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [label, count] of [...firsts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (count > bestCount) {
      best = label;
      bestCount = count;
    }
  }
  return best;
}

export function confidenceLabel(confidence: "low" | "medium" | "high"): string {
  return `${confidence.charAt(0).toUpperCase()}${confidence.slice(1)} confidence`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.?!]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export interface CritiqueView {
  seatId: string;
  label: string;
  title: string;
  detail: string;
  chip: Chip;
}

export function critiqueView(critique: CouncilCritiqueRecord): CritiqueView {
  const { ranking, notes, changedPosition, revisedPosition } = critique.block;
  const [first, ...rest] = ranking;
  const title =
    first === undefined
      ? `${critique.label} gave no ranking`
      : `${critique.label} ranked ${first} first${rest.length > 0 ? `, then ${rest.join(", ")}` : ""}`;
  const sentences: string[] = [];
  const strongest = notes.find((note) => note.label === first) ?? notes[0];
  if (strongest !== undefined) {
    sentences.push(sentence(`Strongest in ${strongest.label}: ${strongest.strongest}`));
  }
  const flawed = notes.find((note) => note.problems.length > 0 && note.problems[0] !== undefined);
  if (flawed !== undefined) {
    sentences.push(sentence(`Problem in ${flawed.label}: ${flawed.problems[0] ?? ""}`));
  }
  if (changedPosition && revisedPosition !== null && revisedPosition.trim() !== "") {
    sentences.push(sentence(`Revised answer: ${revisedPosition}`));
  }
  return {
    seatId: critique.seatId,
    label: critique.label,
    title,
    detail: sentences.join(" "),
    chip: changedPosition
      ? { text: "Revised its answer", tone: "warn" }
      : { text: "Held its position", tone: "plain" },
  };
}

export function verificationTitle(verification: CouncilVerificationRecord): string {
  const { passed, score, winningLabel } = verification.block;
  const subject = winningLabel === null ? "The answers" : `Answer ${winningLabel}`;
  return passed
    ? `${subject} passed with ${score} of 100`
    : `${subject} needs fixes, ${score} of 100`;
}

export interface DecisionChips {
  agreement: Chip;
  confidence: Chip;
  verification: (Chip & { passed: boolean }) | null;
  fallbackChair: boolean;
}

export function decisionChips(council: Council): DecisionChips | null {
  const record = council.decision;
  if (record === null) return null;
  const { agreement, dissent, confidence } = record.block;
  const read = asDecided(council);
  const answered = latestAnswers(read).length;
  const dissenters = new Set(dissent.map((entry) => entry.label)).size;
  const agreed = Math.max(1, answered - dissenters);
  const verification = latestVerification(read);
  return {
    agreement:
      agreement === "unanimous"
        ? { text: "Unanimous", tone: "blue" }
        : agreement === "majority"
          ? { text: `Majority, ${agreed} of ${Math.max(answered, agreed)}`, tone: "blue" }
          : { text: "Split decision", tone: "warn" },
    confidence: { text: confidenceLabel(confidence), tone: "plain" },
    verification:
      verification === null
        ? null
        : verification.block.passed
          ? { text: `Verified, ${verification.block.score} of 100`, tone: "ok", passed: true }
          : {
              text: `Not verified, ${verification.block.score} of 100`,
              tone: "warn",
              passed: false,
            },
    fallbackChair: record.fallbackChair,
  };
}

// ---------------------------------------------------------------------------------------------
// Seat status
// ---------------------------------------------------------------------------------------------

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60)}m`;
}

function at(value: string): number {
  return Date.parse(value);
}

function latestTime(records: readonly { at: string }[]): number | null {
  const times = records.map((record) => at(record.at)).filter((time) => Number.isFinite(time));
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * How long a finished seat worked. The contract carries no per-seat start time, so a voice's
 * time counts from the start of the council and the verifier's and chair's from the end of the
 * phase before theirs.
 */
export function seatDuration(council: Council, seat: CouncilSeat): number | null {
  const latestVerified = latestVerification(council);
  const before = latestTime([...council.answers, ...council.critiques]);
  let from: number | null = null;
  let to: number | null = null;
  if (seat.role === "voice") {
    if (council.round !== 1) return null;
    const answer = council.answers.find((entry) => entry.seatId === seat.seatId);
    if (answer === undefined) return null;
    from = at(council.createdAt);
    to = at(answer.at);
  } else if (seat.role === "verifier") {
    if (latestVerified === null || before === null) return null;
    from = before;
    to = at(latestVerified.at);
  } else if (seat.role === "chair") {
    if (council.decision === null) return null;
    from = latestVerified === null ? before : at(latestVerified.at);
    to = at(council.decision.at);
  }
  if (from === null || to === null || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  return to >= from ? to - from : null;
}

export function seatChip(council: Council, seat: CouncilSeat): Chip {
  switch (seat.status) {
    case "pending":
      return { text: "Waiting", tone: "plain" };
    case "absent":
      return { text: "Absent", tone: "warn" };
    case "failed":
      return { text: "Failed", tone: "bad" };
    case "working": {
      const text =
        seat.role === "thinker"
          ? "Planning"
          : seat.role === "verifier"
            ? "Checking"
            : seat.role === "chair"
              ? "Deciding"
              : council.status === "cross_checking"
                ? "Cross-checking"
                : "Answering";
      return { text, tone: "blue" };
    }
    case "done": {
      const duration = seatDuration(council, seat);
      return {
        text: duration === null ? "Done" : `Done · ${formatDuration(duration)}`,
        tone: "ok",
      };
    }
  }
}

/** An earlier round's cross-checks say nothing about how far this one has got. */
function thisRoundsCritiques(council: Council): CouncilCritiqueRecord[] {
  return latestCritiques(council).filter((critique) => critique.round === council.round);
}

/** What the room says while the council is still working. */
export function waitingNote(
  council: Council,
  providers: readonly ProviderEntry[],
): { title: string; sub: string } | null {
  const voices = council.seats.filter((seat) => seat.role === "voice");
  const seatOf = (role: CouncilSeat["role"]) => council.seats.find((seat) => seat.role === role);
  const name = (seat: CouncilSeat | undefined) =>
    seat === undefined ? "The chair" : modelLabel(seat.model, providers);
  switch (council.status) {
    case "decomposing":
      return {
        title: "Splitting the question",
        sub: `${name(seatOf("thinker"))} is breaking it into parts for the voices.`,
      };
    case "answering": {
      const done = voices.filter((seat) => seat.status === "done").length;
      return {
        title: "The voices are answering alone",
        sub: `${done} of ${voices.length} voices have answered. None of them sees another answer.`,
      };
    }
    case "cross_checking": {
      const done = thisRoundsCritiques(council).length;
      return {
        title: "The voices are ranking each other's answers",
        sub: `${done} of ${voices.length} cross-checks are in. Names stay hidden.`,
      };
    }
    case "verifying": {
      const leading = leadingLabel(thisRoundsCritiques(council));
      const checks = council.plan?.acceptanceChecks.length ?? 0;
      const target = leading === null ? "the leading answer" : `answer ${leading}`;
      const scope = checks > 0 ? ` against the plan's ${checks} checks` : "";
      return {
        title: "The chair decides after verification",
        sub: `${name(seatOf("verifier"))} is checking ${target}${scope}.`,
      };
    }
    case "deciding":
      return {
        title: "The chair is writing the decision",
        sub: `${name(seatOf("chair"))} reads every answer and cross-check, still anonymous.`,
      };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// From the decision to a thread
// ---------------------------------------------------------------------------------------------

export function bulletLines(items: readonly string[]): string[] {
  return items.map((item) => `- ${item}`);
}

/** The first message of a thread started from a decision. */
export function decisionThreadText(council: Council): string | null {
  const record = council.decision;
  if (record === null) return null;
  const { recommendation, reasons, dissent, openQuestions, nextSteps } = record.block;
  const lines = [
    "A council of models decided this question.",
    "",
    `Question: ${council.question.trim()}`,
    "",
    `Decision: ${recommendation}`,
  ];
  if (reasons.length > 0) lines.push("", "Reasons:", ...bulletLines(reasons));
  if (dissent.length > 0) {
    lines.push(
      "",
      "Dissent:",
      ...bulletLines(dissent.map((entry) => `${entry.label}: ${entry.point}`)),
    );
  }
  if (openQuestions.length > 0) lines.push("", "Open questions:", ...bulletLines(openQuestions));
  if (nextSteps.length > 0) lines.push("", "Next steps:", ...bulletLines(nextSteps));
  lines.push("", "Continue from this decision.");
  return lines.join("\n");
}
