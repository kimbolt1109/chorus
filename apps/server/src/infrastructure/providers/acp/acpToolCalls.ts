import type { ItemStatus, TurnItem } from "@chorus/core";

import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";
import { textChangeDiff } from "@/infrastructure/providers/textChangeDiff.js";
import { previewEnd, previewStart, PREVIEW_MAX } from "@/infrastructure/providers/toolPreviews.js";
import { mcpTitle, targetTitle } from "@/infrastructure/providers/toolTitles.js";
import {
  blockText,
  failureFields,
  resultFields,
  valueText,
} from "@/infrastructure/providers/toolResults.js";

type ToolCall = Extract<TurnItem, { type: "tool_call" }>;

/** What a flavor extracts from a tool call beyond the ACP standard fields. */
export interface ToolCallFacts {
  toolName: string;
  /** The command line of an execute call. */
  command?: string;
  /** The folder an execute call runs in, when the agent says it. */
  cwd?: string;
  exitCode?: number;
  isMcp: boolean;
  /** The arguments to show; defaults to rawInput. */
  input?: unknown;
  /** The result text to show; defaults to the call's content text. */
  output?: string;
  /** Files the call touches, when `locations` does not say. */
  paths?: string[];
}

interface FileDiff {
  path: string;
  oldText: string | null;
  newText: string;
}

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
  const cwd = input.cwd ?? input.workdir;
  if (typeof cwd === "string") facts.cwd = cwd;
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
export function toolCallItem(record: ToolCallRecord, facts: ToolCallFacts, cwd?: string): TurnItem {
  const base = { id: record.toolCallId, status: toolCallStatus(record, facts) };
  if (facts.isMcp) return genericToolItem(record, facts, base, "mcp", cwd);
  switch (record.kind) {
    case "execute":
      return commandItem(record, facts, base);
    case "edit":
    case "delete":
    case "move":
      return {
        ...base,
        type: "file_change",
        changes: fileChanges(record, facts),
        ...(base.status === "failed" ? failureFields(failureReason(record, facts)) : {}),
      };
    case "read":
    case "search":
    case "fetch":
      return genericToolItem(record, facts, base, record.kind, cwd);
    default:
      return genericToolItem(record, facts, base, "other", cwd);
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
  let hasMedia = false;
  for (const entry of content ?? []) {
    if (!isRecord(entry) || entry.type !== "content" || !isRecord(entry.content)) continue;
    const text = blockText(entry.content);
    if (text === undefined) continue;
    parts.push(text);
    if (typeof entry.content.text !== "string") hasMedia = true;
  }
  return parts.join(hasMedia ? "\n" : "");
}

function failureReason(record: ToolCallRecord, facts: ToolCallFacts): string | undefined {
  const text = facts.output ?? contentText(record.content);
  const raw = record.rawOutput;
  if (text !== "" || !isRecord(raw)) return text || valueText(raw);
  const error = isRecord(raw.error) ? raw.error.message : raw.error;
  return [error, raw.message, raw.output].find((value) => typeof value === "string");
}

function commandItem(
  record: ToolCallRecord,
  facts: ToolCallFacts,
  base: { id: string; status: ItemStatus },
): TurnItem {
  const output = facts.output ?? contentText(record.content);
  const item: TurnItem = {
    ...base,
    type: "command",
    command: facts.command ?? record.title ?? facts.toolName,
    outputTruncated: output.length > PREVIEW_MAX,
  };
  if (facts.exitCode !== undefined) item.exitCode = facts.exitCode;
  if (output !== "") item.outputPreview = previewEnd(output);
  return item;
}

function fileChanges(
  record: ToolCallRecord,
  facts: ToolCallFacts,
): Extract<TurnItem, { type: "file_change" }>["changes"] {
  const diffs = diffEntries(record.content);
  if (diffs.length > 0) {
    return diffs.map(({ path, oldText, newText }) => {
      const { diff, truncated } = textChangeDiff(path, oldText, newText);
      return {
        path,
        kind: record.kind === "delete" ? "delete" : oldText === null ? "add" : "modify",
        diff,
        ...(truncated ? { diffTruncated: true } : {}),
      };
    });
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
  kind: ToolCall["kind"],
  cwd: string | undefined,
): TurnItem {
  const item: TurnItem = {
    ...base,
    type: "tool_call",
    toolName: facts.toolName,
    kind,
    title: targetOf(record, facts, kind, cwd) ?? record.title ?? facts.toolName,
  };
  const input = valueText(facts.input ?? record.rawInput);
  if (input !== undefined) item.inputPreview = previewStart(input);
  const output = facts.output ?? contentText(record.content);
  return { ...item, ...resultFields(output !== "" ? output : valueText(record.rawOutput)) };
}

function targetOf(
  record: ToolCallRecord,
  facts: ToolCallFacts,
  kind: ToolCall["kind"],
  cwd: string | undefined,
): string | undefined {
  const input = isRecord(record.rawInput) ? record.rawInput : {};
  if (kind === "mcp") {
    const title = mcpTitle(facts.toolName, input);
    return title === facts.toolName ? undefined : title;
  }
  const path = facts.paths?.[0];
  return targetTitle(
    kind,
    path === undefined ? input : { ...input, path: normalizeToolPath(path) },
    cwd,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
