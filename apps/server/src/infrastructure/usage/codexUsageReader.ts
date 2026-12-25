import { basename, join } from "node:path";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  UsageFileCursor,
  UsageFileRead,
} from "@/domain/usage/externalUsage.js";

import { listFilesUnder, readSinceCursor } from "./jsonlTail.js";

const MARKERS = ['"token_count"', '"session_meta"', '"turn_context"'].map((marker) =>
  Buffer.from(marker),
);
const CHORUS_ORIGINATOR = "chorus";
const UNKNOWN_MODEL = "unknown";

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
}

export interface CodexUsageReaderOptions {
  /** Codex's home folder, normally `~/.codex`. */
  codexHome: string;
}

/** Reads the running token totals Codex writes into its rollout files. */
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
    const tail = await readSinceCursor(path, resumable, (raw) =>
      MARKERS.some((marker) => raw.includes(marker)),
    );
    const fallbackSessionId = basename(path, ".jsonl");

    let state: CarryState =
      resumable === null || tail.restarted || carried === null ? freshState() : carried;
    const rows: ExternalUsageRow[] = [];
    let skippedLines = 0;

    for (const line of tail.lines) {
      const outcome = applyLine(state, line.text, line.offset, fallbackSessionId);
      state = outcome.state;
      if (outcome.row !== null) rows.push(outcome.row);
      if (outcome.unreadable) skippedLines += 1;
    }

    return {
      rows,
      cursor: {
        path,
        size: tail.size,
        mtimeMs: tail.mtimeMs,
        offset: tail.nextOffset,
        carry: JSON.stringify(state),
      },
      skippedLines,
    };
  }
}

interface LineOutcome {
  state: CarryState;
  row: ExternalUsageRow | null;
  unreadable: boolean;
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
    return {
      state: {
        ...state,
        sessionId: textOf(payload.id),
        cwd: textOf(payload.cwd),
        originator: textOf(payload.originator),
      },
      row: null,
      unreadable: false,
    };
  }

  if (record.type === "turn_context") {
    const model = textOf(payload.model);
    return {
      state: model === null ? state : { ...state, model },
      row: null,
      unreadable: false,
    };
  }

  if (record.type !== "event_msg" || payload.type !== "token_count") {
    return { state, row: null, unreadable: false };
  }
  if (payload.info === null || payload.info === undefined) {
    return { state, row: null, unreadable: false };
  }

  const total = asObject(asObject(payload.info)?.total_token_usage);
  const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
  if (total === null || Number.isNaN(at)) return { state, row: null, unreadable: true };

  const current = readTotals(total);
  const next: CarryState = { ...state, last: current };
  const growth = growthSince(state.last, current);
  if (growth === null) return { state: next, row: null, unreadable: false };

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
      inputTokens: Math.max(0, growth.input - growth.cached),
      outputTokens: growth.output,
      cacheReadTokens: growth.cached,
      cacheWriteTokens: growth.cacheWrite,
      reasoningTokens: growth.reasoning,
      reportedCostUsd: null,
      startedByChorus: state.originator === CHORUS_ORIGINATOR,
    },
  };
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
  return { sessionId: null, cwd: null, originator: null, model: null, last: null };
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
  if (record === null) return null;
  const last = record.last === null ? null : asObject(record.last);
  if (record.last !== null && last === null) return null;
  return {
    sessionId: textOf(record.sessionId),
    cwd: textOf(record.cwd),
    originator: textOf(record.originator),
    model: textOf(record.model),
    last: last === null ? null : readCarriedTotals(last),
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

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
