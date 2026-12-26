import { basename, join } from "node:path";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  UsageFileCursor,
  UsageFileRead,
} from "@/domain/usage/externalUsage.js";

import { findUnread, listFilesUnder, readLines } from "./jsonlTail.js";

const MARKERS = [
  '"token_count"',
  '"token_usage_record"',
  '"session_meta"',
  '"turn_context"',
  '"thread_settings_applied"',
].map((marker) => Buffer.from(marker));
const CHORUS_ORIGINATOR = "chorus";
const UNKNOWN_MODEL = "unknown";
/**
 * How long after its first line a fork may still be writing the lines it copies from its parent.
 * Longer, and a turn of its own could already have ended.
 */
const COPY_WINDOW_MS = 10_000;

/** A running total as Codex reports it for the whole session so far. */
interface Totals {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  cacheWrite: number;
}

/** What one pass hands to the next one through `cursor.carry`. */
interface CarryState {
  sessionId: string | null;
  cwd: string | null;
  originator: string | null;
  model: string | null;
  last: Totals | null;
  /** Whether the file's session was forked from another one. */
  forked: boolean;
  /** Until when the end of the copied lines may still show; null once it did, and without a fork. */
  copyEndsByMs: number | null;
  /** Whether a fork that refers to its parent has not had an answer from the model yet. */
  awaitsOwnUse: boolean;
}

export interface CodexUsageReaderOptions {
  /** Codex's home folder, normally `~/.codex`. */
  codexHome: string;
}

/**
 * Reads the running token totals Codex writes into its rollout files.
 *
 * A forked session's total goes on from its parent's. Newer Codex versions only refer to the parent,
 * so the first total holds tokens this file has no lines for; older ones copy the parent's lines
 * into the file and then apply the fork's own settings. Both are kept as `inheritedTokens`. A fork
 * without either sign is counted like any other session: too much rather than too little.
 *
 * A turn that ends at the usage limit repeats the last total. In a fork that is the parent's total
 * with the parent's last turn, so it only counts after a `token_usage_record`, which Codex writes
 * for each answer of the model.
 */
export class CodexUsageReader implements ExternalUsageReader {
  readonly source = "codex" as const;

  constructor(private readonly options: CodexUsageReaderOptions) {}

  async listFiles(): Promise<string[]> {
    const accept = (name: string) => name.startsWith("rollout-") && name.endsWith(".jsonl");
    const folders = await Promise.all(
      ["sessions", "archived_sessions"].map((folder) =>
        listFilesUnder(join(this.options.codexHome, folder), accept),
      ),
    );
    return folders.flat().sort();
  }

  async readFile(path: string, previous: UsageFileCursor | null): Promise<UsageFileRead> {
    const carried = previous === null ? null : parseCarry(previous.carry);
    const resumable =
      previous !== null && previous.path === path && (carried !== null || previous.offset === 0)
        ? previous
        : null;
    const part = await findUnread(path, resumable);
    const fallbackSessionId = basename(path, ".jsonl");
    const goesOn = resumable !== null && carried !== null && !part.restarted;

    let state: CarryState = goesOn ? carried : freshState();
    let rows: ExternalUsageRow[] = [];
    let skippedLines = 0;
    let storedCopies = false;

    const offset = await readLines(path, part, hasMarker, (text, lineOffset) => {
      const outcome = applyLine(state, text, lineOffset, fallbackSessionId);
      state = outcome.state;
      if (outcome.copiedSoFar) {
        rows = rows.map(asInherited);
        storedCopies = goesOn;
      }
      if (outcome.row !== null) rows.push(outcome.row);
      if (outcome.unreadable) skippedLines += 1;
    });
    // An earlier pass stored copied lines as use. Read again, they get the same keys.
    if (storedCopies) return this.readFile(path, null);

    return {
      rows,
      cursor: {
        path,
        size: part.size,
        mtimeMs: part.mtimeMs,
        offset,
        carry: JSON.stringify(state),
      },
      skippedLines,
    };
  }
}

function hasMarker(raw: Buffer): boolean {
  return MARKERS.some((marker) => raw.includes(marker));
}

interface LineOutcome {
  state: CarryState;
  row: ExternalUsageRow | null;
  unreadable: boolean;
  /** True when this line says that every line before it was copied from the parent session. */
  copiedSoFar?: boolean;
}

function applyLine(
  state: CarryState,
  text: string,
  offset: number,
  fallbackSessionId: string,
): LineOutcome {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state, row: null, unreadable: true };
  }
  const record = asObject(value);
  const payload = record === null ? null : asObject(record.payload);
  if (record === null || payload === null) return { state, row: null, unreadable: false };

  if (record.type === "session_meta") {
    if (state.sessionId !== null) return { state, row: null, unreadable: false };
    const forked = textOf(payload.forked_from_id) !== null;
    const startedAt = timeOf(record.timestamp);
    return {
      state: {
        ...state,
        sessionId: textOf(payload.id),
        cwd: textOf(payload.cwd),
        originator: textOf(payload.originator),
        forked,
        copyEndsByMs: forked && startedAt !== null ? startedAt + COPY_WINDOW_MS : null,
        awaitsOwnUse: forked && asObject(payload.history_base) !== null,
      },
      row: null,
      unreadable: false,
    };
  }

  if (record.type === "token_usage_record") {
    return { state: { ...state, awaitsOwnUse: false }, row: null, unreadable: false };
  }

  if (record.type === "turn_context") {
    const model = textOf(payload.model);
    return {
      state: model === null ? state : { ...state, model },
      row: null,
      unreadable: false,
    };
  }

  if (record.type === "event_msg" && payload.type === "thread_settings_applied") {
    if (state.copyEndsByMs === null || payload.thread_id !== state.sessionId) {
      return { state, row: null, unreadable: false };
    }
    const inTime = (timeOf(record.timestamp) ?? Infinity) <= state.copyEndsByMs;
    return {
      state: { ...state, copyEndsByMs: null },
      row: null,
      unreadable: false,
      copiedSoFar: inTime && state.last !== null,
    };
  }

  if (record.type !== "event_msg" || payload.type !== "token_count") {
    return { state, row: null, unreadable: false };
  }
  if (payload.info === null || payload.info === undefined) {
    return { state, row: null, unreadable: false };
  }

  const info = asObject(payload.info);
  const total = asObject(info?.total_token_usage);
  const at = timeOf(record.timestamp);
  if (total === null || at === null) return { state, row: null, unreadable: true };

  const current = readTotals(total);
  const next: CarryState = { ...state, last: current };
  const parent =
    state.forked && state.last === null
      ? inheritedTotal(state, current, asObject(info?.last_token_usage))
      : null;
  const growth = growthSince(state.last ?? parent, current);
  if (growth === null && parent === null) return { state: next, row: null, unreadable: false };

  const sessionId = state.sessionId ?? fallbackSessionId;
  return {
    state: next,
    unreadable: false,
    row: {
      source: "codex",
      sessionId,
      messageKey: `${sessionId}:${offset}`,
      at: new Date(at).toISOString(),
      model: state.model ?? UNKNOWN_MODEL,
      projectPath: state.cwd,
      inputTokens: Math.max(0, (growth?.input ?? 0) - (growth?.cached ?? 0)),
      outputTokens: growth?.output ?? 0,
      cacheReadTokens: growth?.cached ?? 0,
      cacheWriteTokens: growth?.cacheWrite ?? 0,
      reasoningTokens: growth?.reasoning ?? 0,
      ...(parent === null ? {} : { inheritedTokens: parent.input + parent.output }),
      reportedCostUsd: null,
      startedByChorus: state.originator === CHORUS_ORIGINATOR,
    },
  };
}

/** A copied line's row: kept, so that it replaces one stored as use, but with nothing used. */
function asInherited(row: ExternalUsageRow): ExternalUsageRow {
  return {
    ...row,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    inheritedTokens:
      row.inputTokens + row.cacheReadTokens + row.outputTokens + (row.inheritedTokens ?? 0),
  };
}

/** What a fork's first total took over from its parent, or null when that is nothing or unknown. */
function inheritedTotal(
  state: CarryState,
  current: Totals,
  lastTurn: Record<string, unknown> | null,
): Totals | null {
  if (state.awaitsOwnUse) return isEmpty(current) ? null : current;
  return totalBefore(current, lastTurn);
}

/** The running total before the last turn, or null when the turn's size is missing or impossible. */
function totalBefore(current: Totals, lastTurn: Record<string, unknown> | null): Totals | null {
  if (typeof lastTurn?.input_tokens !== "number") return null;
  const last = readTotals(lastTurn);
  return isLower(current, last) ? null : growthSince(last, current);
}

/**
 * What the running total grew by. A total that repeats adds nothing (null). A total with any part
 * lower than before is a new count, so the whole current total is the growth: never negative.
 */
function growthSince(last: Totals | null, current: Totals): Totals | null {
  if (last === null || isLower(current, last)) return isEmpty(current) ? null : current;
  const growth: Totals = {
    input: current.input - last.input,
    cached: current.cached - last.cached,
    output: current.output - last.output,
    reasoning: current.reasoning - last.reasoning,
    cacheWrite: current.cacheWrite - last.cacheWrite,
  };
  return isEmpty(growth) ? null : growth;
}

function isLower(current: Totals, last: Totals): boolean {
  return (
    current.input < last.input ||
    current.cached < last.cached ||
    current.output < last.output ||
    current.reasoning < last.reasoning ||
    current.cacheWrite < last.cacheWrite
  );
}

function isEmpty(totals: Totals): boolean {
  return (
    totals.input === 0 &&
    totals.cached === 0 &&
    totals.output === 0 &&
    totals.reasoning === 0 &&
    totals.cacheWrite === 0
  );
}

function readTotals(source: Record<string, unknown>): Totals {
  return {
    input: countOf(source.input_tokens),
    cached: countOf(source.cached_input_tokens),
    output: countOf(source.output_tokens),
    reasoning: countOf(source.reasoning_output_tokens),
    cacheWrite: countOf(source.cache_write_input_tokens),
  };
}

function freshState(): CarryState {
  return {
    sessionId: null,
    cwd: null,
    originator: null,
    model: null,
    last: null,
    forked: false,
    copyEndsByMs: null,
    awaitsOwnUse: false,
  };
}

function parseCarry(carry: string | null): CarryState | null {
  if (carry === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(carry);
  } catch {
    return null;
  }
  const record = asObject(value);
  // State without these comes from a version that knew less about forks: read the file again.
  if (typeof record?.forked !== "boolean" || typeof record.awaitsOwnUse !== "boolean") return null;
  const last = record.last === null ? null : asObject(record.last);
  if (record.last !== null && last === null) return null;
  return {
    sessionId: textOf(record.sessionId),
    cwd: textOf(record.cwd),
    originator: textOf(record.originator),
    model: textOf(record.model),
    last: last === null ? null : readCarriedTotals(last),
    forked: record.forked,
    copyEndsByMs: typeof record.copyEndsByMs === "number" ? record.copyEndsByMs : null,
    awaitsOwnUse: record.awaitsOwnUse,
  };
}

function readCarriedTotals(source: Record<string, unknown>): Totals {
  return {
    input: countOf(source.input),
    cached: countOf(source.cached),
    output: countOf(source.output),
    reasoning: countOf(source.reasoning),
    cacheWrite: countOf(source.cacheWrite),
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function timeOf(value: unknown): number | null {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
