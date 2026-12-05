import type { ItemStatus, TurnItem } from "@chorus/core";

import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";

/** What a flavor extracts from a tool call beyond the ACP standard fields. */
export interface ToolCallFacts {
  toolName: string;
  /** The command line of an execute call. */
  command?: string;
  exitCode?: number;
  isMcp: boolean;
  /** The arguments to show; defaults to rawInput. */
  input?: unknown;
  /** The result text to show; defaults to the call's content text. */
  output?: string;
  /** Files the call touches, when `locations` does not say. */
  paths?: string[];
}

export interface FileDiff {
  path: string;
  oldText: string | null;
  newText: string;
}

const PREVIEW_MAX = 16_384;
const DIFF_MAX = 200_000;

export function mergeToolCall(
  previous: ToolCallRecord | undefined,
  update: ToolCallRecord,
): ToolCallRecord {
  return { ...previous, ...update };
}

/** Reads the standard ACP fields (rawInput.command, rawOutput.exit_code); flavors extend this. */
export function genericToolFacts(record: ToolCallRecord): ToolCallFacts {
  const input = isRecord(record.rawInput) ? record.rawInput : {};
  const facts: ToolCallFacts = {
    toolName: record.name ?? record.title ?? record.kind ?? "tool",
    isMcp: false,
  };
  const command = commandText(input.command);
  if (command !== undefined) facts.command = command;
  const exitCode = readExitCode(record.rawOutput);
  if (exitCode !== undefined) facts.exitCode = exitCode;
  const paths = [input.path, input.file_path, input.filePath].filter(
    (value): value is string => typeof value === "string",
  );
  if (paths.length > 0) facts.paths = paths;
  return facts;
}

export function readExitCode(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined;
  const code = rawOutput.exit_code ?? rawOutput.exitCode;
  return typeof code === "number" && Number.isInteger(code) ? code : undefined;
}

function commandText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) {
    return value.join(" ");
  }
  return undefined;
}

export function toolCallStatus(record: ToolCallRecord, facts: ToolCallFacts): ItemStatus {
  switch (record.status) {
    case "pending":
      return "pending";
    case "completed":
      return facts.exitCode !== undefined && facts.exitCode !== 0 ? "failed" : "completed";
    case "failed":
      return "failed";
    default:
      return "running";
  }
}

/** Builds the whole-entity snapshot for a tool call as it stands now. */
export function toolCallItem(record: ToolCallRecord, facts: ToolCallFacts): TurnItem {
  const base = { id: record.toolCallId, status: toolCallStatus(record, facts) };
  if (facts.isMcp) return genericToolItem(record, facts, base, "mcp");
  switch (record.kind) {
    case "execute":
      return commandItem(record, facts, base);
    case "edit":
    case "delete":
    case "move":
      return { ...base, type: "file_change", changes: fileChanges(record, facts) };
    case "read":
      return genericToolItem(record, facts, base, "read");
    case "search":
      return genericToolItem(record, facts, base, "search");
    case "fetch":
      return genericToolItem(record, facts, base, "fetch");
    default:
      return genericToolItem(record, facts, base, "other");
  }
}

/** `/C:/lab/a%20b` and `C:/lab/a b` both become `C:\lab\a b`; other paths pass through. */
export function normalizeToolPath(raw: string): string {
  let path = raw;
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  if (/%[0-9A-Fa-f]{2}/.test(path)) {
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep the path as the agent wrote it
    }
  }
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\//g, "\\") : path;
}

export function locationPaths(record: ToolCallRecord): string[] {
  const paths: string[] = [];
  for (const location of record.locations ?? []) {
    if (isRecord(location) && typeof location.path === "string") {
      paths.push(normalizeToolPath(location.path));
    }
  }
  return paths;
}

export function diffEntries(content: unknown[] | undefined): FileDiff[] {
  const diffs: FileDiff[] = [];
  for (const entry of content ?? []) {
    if (!isRecord(entry) || entry.type !== "diff") continue;
    if (typeof entry.path !== "string" || typeof entry.newText !== "string") continue;
    diffs.push({
      path: normalizeToolPath(entry.path),
      oldText: typeof entry.oldText === "string" ? entry.oldText : null,
      newText: entry.newText,
    });
  }
  return diffs;
}

export function contentText(content: unknown[] | undefined): string {
  const parts: string[] = [];
  for (const entry of content ?? []) {
    if (!isRecord(entry) || entry.type !== "content" || !isRecord(entry.content)) continue;
    if (typeof entry.content.text === "string") parts.push(entry.content.text);
  }
  return parts.join("");
}

/** A whole-file replacement diff; ACP carries old and new text, not hunks. */
export function unifiedDiff(path: string, oldText: string | null, newText: string): string {
  const shown = path.replace(/\\/g, "/");
  const before = oldText === null ? [] : splitLines(oldText);
  const after = splitLines(newText);
  const header = `--- ${oldText === null ? "/dev/null" : `a/${shown}`}\n+++ b/${shown}\n`;
  const range = (lines: string[]): string => (lines.length === 0 ? "0,0" : `1,${lines.length}`);
  const body = [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)];
  const diff = `${header}@@ -${range(before)} +${range(after)} @@\n${body.join("\n")}\n`;
  return diff.length <= DIFF_MAX ? diff : `${diff.slice(0, DIFF_MAX)}\n[diff truncated]\n`;
}

export function previewOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === "string" ? value : safeStringify(value);
  return text === undefined ? undefined : text.slice(0, PREVIEW_MAX);
}

function commandItem(
  record: ToolCallRecord,
  facts: ToolCallFacts,
  base: { id: string; status: ItemStatus },
): TurnItem {
  const output = facts.output ?? contentText(record.content);
  const truncated = output.length > PREVIEW_MAX;
  const item: TurnItem = {
    ...base,
    type: "command",
    command: facts.command ?? record.title ?? facts.toolName,
    outputTruncated: truncated,
  };
  if (facts.exitCode !== undefined) item.exitCode = facts.exitCode;
  if (output !== "") item.outputPreview = truncated ? output.slice(-PREVIEW_MAX) : output;
  return item;
}

function fileChanges(
  record: ToolCallRecord,
  facts: ToolCallFacts,
): Extract<TurnItem, { type: "file_change" }>["changes"] {
  const diffs = diffEntries(record.content);
  if (diffs.length > 0) {
    return diffs.map((diff) => ({
      path: diff.path,
      kind: record.kind === "delete" ? "delete" : diff.oldText === null ? "add" : "modify",
      diff: unifiedDiff(diff.path, diff.oldText, diff.newText),
    }));
  }
  const paths = locationPaths(record);
  const known = paths.length > 0 ? paths : (facts.paths ?? []).map(normalizeToolPath);
  if (record.kind === "move") {
    const [from, to] = known;
    return from === undefined
      ? []
      : [{ path: from, kind: "rename", ...(to ? { movePath: to } : {}) }];
  }
  const kind = record.kind === "delete" ? "delete" : "modify";
  return known.map((path) => ({ path, kind }));
}

function genericToolItem(
  record: ToolCallRecord,
  facts: ToolCallFacts,
  base: { id: string; status: ItemStatus },
  kind: "read" | "search" | "fetch" | "mcp" | "other",
): TurnItem {
  const item: TurnItem = {
    ...base,
    type: "tool_call",
    toolName: facts.toolName,
    kind,
    title: record.title ?? facts.toolName,
  };
  const input = previewOf(facts.input ?? record.rawInput);
  if (input !== undefined) item.inputPreview = input;
  const output = facts.output ?? contentText(record.content);
  const result = output !== "" ? output.slice(0, PREVIEW_MAX) : previewOf(record.rawOutput);
  if (result !== undefined) item.resultPreview = result;
  return item;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

function safeStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
