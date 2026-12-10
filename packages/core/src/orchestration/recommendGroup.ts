import type { Effort, ModelInfo } from "../provider/models.js";
import type { QuotaWindow } from "../provider/profiles.js";
import type { ProviderEntry } from "../sync/streams.js";
import {
  GroupPolicySchema,
  type Group,
  type GroupMember,
  type Seat,
  type Strength,
} from "./groups.js";
import type { ModelScorecardEntry } from "./layers.js";

/**
 * The Chief of Staff's team suggestion: looks across the connected providers and proposes a
 * lead, builders, a reviewer from another provider, a judge and council voices. Pure: it reads
 * what the app already knows (provider status, vendor connection, scorecard) and never runs a model.
 */

export interface RecommendInput {
  readonly providers: readonly ProviderEntry[];
  readonly scorecard?: readonly ModelScorecardEntry[];
  readonly id?: string;
  readonly name?: string;
  /**
   * A model whose quota window is at or past this percent is left out. Defaults to the group
   * policy's own `usageCutoffPercent`.
   */
  readonly cutoffPercent?: number;
}

export interface RecommendedGroup {
  /** Null when no connected provider lists a model yet. */
  readonly group: Group | null;
  /** Plain-language reasons and skipped providers, safe to show to the user. */
  readonly notes: readonly string[];
}

interface Candidate {
  readonly entry: ProviderEntry;
  readonly info: ModelInfo;
  readonly strength: Strength;
  /** Position in its provider's own list: earlier is the CLI's own preference. */
  readonly listIndex: number;
  /** Average review score when the model has finished at least `MIN_SCORED_TASKS` tasks. */
  readonly score: number | null;
}

const MIN_SCORED_TASKS = 3;
const MAX_VOICES = 3;
const STRENGTH_RANK: Record<Strength, number> = { light: 1, standard: 2, heavy: 3 };
const EFFORT_ORDER: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const LIGHT_WORDS = new Set(["haiku", "mini", "nano", "lite", "flash", "small", "tiny", "free"]);
const HEAVY_WORDS = new Set(["opus", "pro", "max", "ultra", "sol", "large", "fable", "thinking"]);
const NOT_A_CHAT_MODEL = /embed|whisper|tts|rerank|moderation|transcribe/i;

/** Reads a model's tier from the words in its name; a name with no known word is standard. */
export function inferStrength(model: Pick<ModelInfo, "id" | "label">): Strength {
  const words = `${model.id} ${model.label}`.toLowerCase().split(/[^a-z0-9]+/);
  if (words.some((word) => LIGHT_WORDS.has(word))) return "light";
  if (words.some((word) => HEAVY_WORDS.has(word))) return "heavy";
  return "standard";
}

export function recommendGroup(input: RecommendInput): RecommendedGroup {
  const notes: string[] = [];
  const usable: ProviderEntry[] = [];
  for (const entry of input.providers) {
    const reason = unusableReason(entry);
    if (reason === null) usable.push(entry);
    else if (reason !== "") notes.push(reason);
  }

  const scorecard = input.scorecard ?? [];
  const cutoffPercent = input.cutoffPercent ?? GroupPolicySchema.parse({}).usageCutoffPercent;
  const candidates = withoutSpent(
    usable.flatMap((entry) => candidatesOf(entry, scorecard, notes)),
    cutoffPercent,
    notes,
  );
  const providerIds = rankedProviderIds(candidates, usable);
  const leadProvider = providerIds[0];
  const lead =
    leadProvider === undefined
      ? null
      : best(candidates, { provider: leadProvider, strengths: ["heavy", "standard", "light"] });
  if (lead === null) {
    return { group: null, notes: [...notes, "No connected provider lists a model yet."] };
  }

  const members = new Map<string, GroupMember>();
  const add = (candidate: Candidate, seat: Seat, strength: Strength = candidate.strength): void => {
    const key = `${candidate.entry.profile.id}\u0000${candidate.info.id}`;
    const existing = members.get(key);
    if (existing === undefined) {
      members.set(key, {
        id: `${candidate.entry.profile.id}:${candidate.info.id}`,
        ref: refOf(candidate, strength),
        seats: [seat],
        strength,
        lens: null,
      });
    } else if (!existing.seats.includes(seat)) {
      existing.seats.push(seat);
    }
  };

  add(lead, "lead");
  add(lead, "builder");
  notes.push(`Lead and builder: ${describe(lead)}, the strongest connected model.`);

  const otherProviders = providerIds.filter((id) => id !== leadProvider);
  const reviewer = pickReviewer(candidates, otherProviders);
  // With a third provider the second builder comes from outside the reviewer's, so the provider
  // that reviews a task is not the one that built it; with only two they cannot be kept apart.
  const apartFromReviewer = otherProviders.filter((id) => id !== reviewer?.entry.profile.id);
  const second =
    firstBest(candidates, apartFromReviewer, ["heavy", "standard"]) ??
    firstBest(candidates, otherProviders, ["heavy", "standard"]);
  if (second !== null) {
    add(second, "builder");
    notes.push(`Builder on a second provider: ${describe(second)}.`);
  }

  const cheap = best(candidates, { strengths: ["light"], preferNot: lead.entry.profile.id });
  if (cheap !== null) {
    add(cheap, "builder", "light");
    notes.push(`Easy tasks: ${describe(cheap)}, a light model.`);
  }

  let reviewIsolation: "native_only" | "allow_isolated" = "allow_isolated";
  if (reviewer === null) {
    notes.push("Connect a second provider so a different model can review the work.");
  } else {
    add(reviewer, "reviewer");
    const native = reviewer.entry.capabilities.permissionModes.includes("plan");
    reviewIsolation = native ? "native_only" : "allow_isolated";
    notes.push(
      native
        ? `Reviewer: ${describe(reviewer)}, on another provider, with its own read-only Plan mode.`
        : `Reviewer: ${describe(reviewer)}, on another provider, kept read-only by working in an isolated copy.`,
    );
  }

  add(reviewer !== null && reviewer.strength !== "light" ? reviewer : (second ?? lead), "judge");

  const voices = voicesFrom(candidates, providerIds);
  for (const voice of voices) add(voice, "voice");
  if (voices.length < 2)
    notes.push("A council needs at least two voices from different providers.");

  const group: Group = {
    id: input.id ?? "chief-suggestion",
    name: input.name ?? "Chief's suggestion",
    members: [...members.values()],
    policy: {
      ...GroupPolicySchema.parse({}),
      reviewersPerTask: reviewer === null ? 0 : 1,
      reviewIsolation,
    },
    advancedRouting: null,
  };
  return { group, notes };
}

function unusableReason(entry: ProviderEntry): string | null {
  const { profile, status } = entry;
  if (!profile.enabled || profile.kind === "replay") return "";
  if (status === null) return `${profile.label} is still being checked.`;
  if (!status.installed) return `${profile.label} is not installed.`;
  if (status.signedIn === "no") return `${profile.label} is signed out.`;
  if (status.models.length === 0) return `${profile.label} lists no models yet.`;
  return null;
}

function candidatesOf(
  entry: ProviderEntry,
  scorecard: readonly ModelScorecardEntry[],
  notes: string[],
): Candidate[] {
  const status = entry.status;
  if (status === null) return [];
  const closed = new Set(
    (status.groups ?? []).filter((group) => !group.connected).map((group) => group.id),
  );
  if (closed.size > 0) {
    const names = [...closed].slice(0, 3).join(", ");
    notes.push(`${entry.profile.label}: vendors not connected, so not used (${names}).`);
  }
  const result: Candidate[] = [];
  status.models.forEach((info, listIndex) => {
    if (NOT_A_CHAT_MODEL.test(info.id)) return;
    if (info.group !== undefined && closed.has(info.group)) return;
    const scored = scorecard.find(
      (row) =>
        row.profileId === entry.profile.id &&
        row.model === info.id &&
        row.tasksCompleted >= MIN_SCORED_TASKS,
    );
    result.push({
      entry,
      info,
      strength: inferStrength(info),
      listIndex,
      score: scored?.averageScore ?? null,
    });
  });
  return result;
}

/** The fullest window of the candidate's provider that is at the cutoff and covers its model. */
function spentWindow(candidate: Candidate, cutoffPercent: number): QuotaWindow | null {
  let worst: QuotaWindow | null = null;
  for (const window of candidate.entry.quota?.windows ?? []) {
    if (window.usedPercent < cutoffPercent) continue;
    if (window.pool !== null && window.pool !== candidate.info.quotaPool) continue;
    if (worst === null || window.usedPercent > worst.usedPercent) worst = window;
  }
  return worst;
}

/**
 * Drops the models whose quota is at the cutoff, one note per provider that lost any. When that
 * would leave nothing, it keeps them all: a team that waits for a reset beats no team.
 */
function withoutSpent(
  candidates: readonly Candidate[],
  cutoffPercent: number,
  notes: string[],
): Candidate[] {
  const worstByProvider = new Map<string, { label: string; window: QuotaWindow }>();
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    const window = spentWindow(candidate, cutoffPercent);
    if (window === null) {
      kept.push(candidate);
      continue;
    }
    const id = candidate.entry.profile.id;
    const known = worstByProvider.get(id);
    if (known === undefined || window.usedPercent > known.window.usedPercent) {
      worstByProvider.set(id, { label: candidate.entry.profile.label, window });
    }
  }
  if (kept.length === 0) {
    if (candidates.length > 0) {
      notes.push("Every connected tool is at its usage limit, so the team will wait for a reset.");
    }
    return [...candidates];
  }
  for (const { label, window } of worstByProvider.values()) {
    notes.push(
      `${label} is at ${Math.round(window.usedPercent)}% of its ${window.label} window, so it is left out.`,
    );
  }
  return kept;
}

/** Providers strongest first: by the best tier they offer, then their best score, then list order. */
function rankedProviderIds(
  candidates: readonly Candidate[],
  usable: readonly ProviderEntry[],
): string[] {
  const power = new Map<string, { tier: number; score: number }>();
  for (const candidate of candidates) {
    const id = candidate.entry.profile.id;
    const known = power.get(id) ?? { tier: 0, score: -1 };
    power.set(id, {
      tier: Math.max(known.tier, STRENGTH_RANK[candidate.strength]),
      score: Math.max(known.score, candidate.score ?? -1),
    });
  }
  return usable
    .map((entry, order) => ({ id: entry.profile.id, order, trust: trustOf(entry) }))
    .filter(({ id }) => power.has(id))
    .sort((a, b) => {
      const left = power.get(a.id);
      const right = power.get(b.id);
      return (
        (right?.tier ?? 0) - (left?.tier ?? 0) ||
        (right?.score ?? -1) - (left?.score ?? -1) ||
        b.trust - a.trust ||
        a.order - b.order
      );
    })
    .map(({ id }) => id);
}

/** With nothing else to go on, a tool known to be signed in and able to review read-only comes first. */
function trustOf(entry: ProviderEntry): number {
  return (
    (entry.status?.signedIn === "yes" ? 2 : 0) +
    (entry.capabilities.permissionModes.includes("plan") ? 1 : 0)
  );
}

interface BestOptions {
  readonly provider?: string;
  readonly strengths: readonly Strength[];
  readonly preferNot?: string;
}

/** The best candidate of the first tier in `strengths` that has any: scored first, list order next. */
function best(candidates: readonly Candidate[], options: BestOptions): Candidate | null {
  for (const strength of options.strengths) {
    const pool = candidates.filter(
      (candidate) =>
        candidate.strength === strength &&
        (options.provider === undefined || candidate.entry.profile.id === options.provider),
    );
    if (pool.length === 0) continue;
    const preferred =
      options.preferNot === undefined
        ? pool
        : pool.filter((candidate) => candidate.entry.profile.id !== options.preferNot);
    return [...(preferred.length > 0 ? preferred : pool)].sort(byQuality)[0] ?? null;
  }
  return null;
}

function byQuality(a: Candidate, b: Candidate): number {
  return (b.score ?? -1) - (a.score ?? -1) || a.listIndex - b.listIndex;
}

/** The best model of the first provider in `providerIds` that has one in the given tiers. */
function firstBest(
  candidates: readonly Candidate[],
  providerIds: readonly string[],
  strengths: readonly Strength[],
): Candidate | null {
  for (const provider of providerIds) {
    const found = best(candidates, { provider, strengths });
    if (found !== null) return found;
  }
  return null;
}

/** A reviewer on another provider: one with its own read-only Plan mode beats one that has none. */
function pickReviewer(
  candidates: readonly Candidate[],
  otherProviders: readonly string[],
): Candidate | null {
  const native = otherProviders.filter((id) =>
    candidates.some(
      (candidate) =>
        candidate.entry.profile.id === id &&
        candidate.entry.capabilities.permissionModes.includes("plan"),
    ),
  );
  return (
    firstBest(candidates, native, ["heavy", "standard"]) ??
    firstBest(candidates, otherProviders, ["heavy", "standard", "light"])
  );
}

function voicesFrom(candidates: readonly Candidate[], providerIds: readonly string[]): Candidate[] {
  const voices: Candidate[] = [];
  for (const provider of providerIds) {
    if (voices.length >= MAX_VOICES) break;
    const found = best(candidates, { provider, strengths: ["heavy", "standard"] });
    if (found !== null) voices.push(found);
  }
  return voices;
}

function refOf(candidate: Candidate, strength: Strength): GroupMember["ref"] {
  const effort = effortFor(candidate.info, strength);
  const base = { profileId: candidate.entry.profile.id, model: candidate.info.id };
  return effort === undefined ? base : { ...base, effort };
}

/** Heavy work runs at "high", standard at "medium", light at the lowest the model offers. */
function effortFor(info: ModelInfo, strength: Strength): Effort | undefined {
  const offered = EFFORT_ORDER.filter((effort) => info.efforts.includes(effort));
  if (offered.length === 0) return undefined;
  const wanted: Effort = strength === "heavy" ? "high" : strength === "standard" ? "medium" : "low";
  if (offered.includes(wanted)) return wanted;
  if (strength === "light") return offered[0];
  return info.defaultEffort !== undefined && offered.includes(info.defaultEffort)
    ? info.defaultEffort
    : offered[Math.min(1, offered.length - 1)];
}

function describe(candidate: Candidate): string {
  const score =
    candidate.score === null ? "" : `, scores ${Math.round(candidate.score)} on past tasks`;
  return `${candidate.info.label || candidate.info.id} on ${candidate.entry.profile.label}${score}`;
}
