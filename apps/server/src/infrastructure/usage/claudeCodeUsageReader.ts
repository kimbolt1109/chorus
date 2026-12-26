import { join } from "node:path";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  UsageFileCursor,
  UsageFileRead,
} from "@/domain/usage/externalUsage.js";

import { findUnread, listFilesUnder, readLines } from "./jsonlTail.js";

/** Only these lines carry token counts; in real transcripts they are a few percent of the bytes. */
const USAGE_MARKER = Buffer.from('"usage"');
const SYNTHETIC_MODEL = "<synthetic>";
/**
 * Left in every cursor. A cursor without it comes from a version that did not keep the one-hour part
 * of a cache write, so its file is read again once; the rows replace the ones stored before.
 */
const ROW_FORMAT = "cache-write-1h";

type ParsedLine =
  { kind: "row"; row: ExternalUsageRow } | { kind: "ignored" } | { kind: "unreadable" };

export interface ClaudeCodeUsageReaderOptions {
  /** Claude Code's config folder, normally `~/.claude`. */
  configDir: string;
}

/** Reads the token counts Claude Code writes into the .jsonl files under `<configDir>/projects`. */
export class ClaudeCodeUsageReader implements ExternalUsageReader {
  readonly source = "claude_code" as const;

  constructor(private readonly options: ClaudeCodeUsageReaderOptions) {}

  listFiles(): Promise<string[]> {
    return listFilesUnder(join(this.options.configDir, "projects"), (name) =>
      name.endsWith(".jsonl"),
    );
  }

  async readFile(path: string, previous: UsageFileCursor | null): Promise<UsageFileRead> {
    const resumable = previous?.carry === ROW_FORMAT ? previous : null;
    const part = await findUnread(path, resumable);
    const rows = new Map<string, ExternalUsageRow>();
    let skippedLines = 0;

    const offset = await readLines(path, part, hasUsage, (text) => {
      const parsed = parseLine(text);
      if (parsed.kind === "unreadable") skippedLines += 1;
      else if (parsed.kind === "row") rows.set(parsed.row.messageKey, parsed.row);
    });

    return {
      rows: [...rows.values()],
      cursor: { path, size: part.size, mtimeMs: part.mtimeMs, offset, carry: ROW_FORMAT },
      skippedLines,
    };
  }
}

function hasUsage(raw: Buffer): boolean {
  return raw.includes(USAGE_MARKER);
}

function parseLine(text: string): ParsedLine {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "unreadable" };
  }

  const record = asObject(value);
  if (record === null || record.type !== "assistant") return { kind: "ignored" };
  const message = asObject(record.message);
  const usage = message === null ? null : asObject(message.usage);
  if (message === null || usage === null) return { kind: "ignored" };
  if (message.model === SYNTHETIC_MODEL) return { kind: "ignored" };

  const { timestamp, sessionId } = record;
  if (
    typeof message.id !== "string" ||
    typeof sessionId !== "string" ||
    typeof timestamp !== "string" ||
    Number.isNaN(Date.parse(timestamp))
  ) {
    return { kind: "unreadable" };
  }

  const cacheWrite1hTokens = countOf(asObject(usage.cache_creation)?.ephemeral_1h_input_tokens);
  const requestId = typeof record.requestId === "string" ? record.requestId : "";
  return {
    kind: "row",
    row: {
      source: "claude_code",
      sessionId,
      messageKey: `${message.id}:${requestId}`,
      at: new Date(timestamp).toISOString(),
      model: typeof message.model === "string" && message.model !== "" ? message.model : "unknown",
      projectPath: typeof record.cwd === "string" && record.cwd !== "" ? record.cwd : null,
      inputTokens: countOf(usage.input_tokens),
      outputTokens: countOf(usage.output_tokens),
      cacheReadTokens: countOf(usage.cache_read_input_tokens),
      cacheWriteTokens: countOf(usage.cache_creation_input_tokens),
      ...(cacheWrite1hTokens === 0 ? {} : { cacheWrite1hTokens }),
      reasoningTokens: 0,
      reportedCostUsd: null,
      startedByChorus: false,
    },
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
