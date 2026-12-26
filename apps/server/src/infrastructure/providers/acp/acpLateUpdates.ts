import type { TurnItem } from "@chorus/core";

import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";

/** What an update to a finished call brings that the published item does not have. */
export interface LateNews {
  status: boolean;
  input: boolean;
}

export function isFinished(record: ToolCallRecord): boolean {
  return record.status === "completed" || record.status === "failed";
}

/** A finished call without its input and output, which can be megabytes the item only previews. */
export function finishedRecord(record: ToolCallRecord): ToolCallRecord {
  const { toolCallId, title, name, kind, status } = record;
  return { toolCallId, title, name, kind, status };
}

/**
 * The published item with what a late update adds. `next` was read from a trimmed record, so a
 * field it lacks says nothing about the call.
 */
export function withLateUpdate(published: TurnItem, next: TurnItem, news: LateNews): TurnItem {
  const status = news.status ? next.status : published.status;
  if (published.type === "command" && next.type === "command") {
    return {
      ...published,
      status,
      ...(news.input ? { command: next.command } : {}),
      ...(next.exitCode === undefined ? {} : { exitCode: next.exitCode }),
      ...(next.outputPreview === undefined
        ? {}
        : { outputPreview: next.outputPreview, outputTruncated: next.outputTruncated }),
    };
  }
  if (published.type === "file_change" && next.type === "file_change") {
    const hasDiff = next.changes.some((change) => change.diff !== undefined);
    const { failure, ...rest } = published;
    const reason = next.failure ?? failure;
    return {
      ...rest,
      status,
      ...(hasDiff || published.changes.length === 0 ? { changes: next.changes } : {}),
      ...(status === "failed" && reason !== undefined ? { failure: reason } : {}),
    };
  }
  if (published.type === "tool_call" && next.type === "tool_call") {
    const { toolName, title, inputPreview } = news.input ? next : published;
    const { resultPreview, resultTruncated } = next.resultPreview === undefined ? published : next;
    return {
      ...published,
      status,
      toolName,
      title,
      inputPreview,
      resultPreview,
      resultTruncated,
    };
  }
  return { ...published, status };
}
