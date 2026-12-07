import type { AnnouncementMode, RequestState, Run, ThreadItem } from "@chorus/core";

export interface AnnouncementBatch {
  /** Differences since the last batch, newest last. */
  messages: string[];
  /** Everything already announced, so a re-render never repeats itself. */
  seen: Set<string>;
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "");
  const trimmed = line?.trim() ?? "";
  return trimmed.length > 160 ? trimmed.slice(0, 157) + "…" : trimmed;
}

const RUN_WORDS: Partial<Record<Run["status"], string>> = {
  running: "started",
  completed: "completed",
  failed: "failed",
};

/**
 * The polite screen-reader lines for what changed since the last snapshot.
 * Reasoning items are never announced in any mode.
 */
export function collectAnnouncements(
  input: {
    runs: readonly Run[];
    items: readonly ThreadItem[];
    requests: readonly RequestState[];
  },
  mode: AnnouncementMode,
  seen: ReadonlySet<string>,
): AnnouncementBatch {
  const next = new Set(seen);
  const messages: string[] = [];

  function announce(key: string, message: string) {
    if (next.has(key)) return;
    next.add(key);
    messages.push(message);
  }

  for (const run of input.runs) {
    const word = RUN_WORDS[run.status];
    if (word !== undefined) announce(`run:${run.id}:${run.status}`, `Turn ${run.ordinal} ${word}.`);
  }

  for (const request of input.requests) {
    if (request.status !== "open") continue;
    const prefix = request.request.kind === "approval" ? "Approval needed" : "Question from agent";
    announce(`request:${request.request.id}`, `${prefix}: ${request.request.title}`);
  }

  if (mode === "status") return { messages, seen: next };

  for (const entry of input.items) {
    const item = entry.item;
    if (item.type === "reasoning") continue;
    if (item.type === "assistant_message" && item.text.trim() !== "" && !item.streaming) {
      announce(`item:${item.id}:message`, `Agent: ${firstLine(item.text)}`);
      continue;
    }
    if (mode !== "everything" || item.status !== "completed") continue;
    if (item.type === "tool_call") {
      announce(`item:${item.id}:tool`, `Tool ${item.toolName} finished: ${item.title}`);
    } else if (item.type === "command") {
      announce(`item:${item.id}:command`, `Command finished: ${firstLine(item.command)}`);
    } else if (item.type === "file_change") {
      const paths = item.changes.map((change) => change.path);
      if (paths.length === 0) continue;
      const shown = paths.slice(0, 3).join(", ");
      const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
      announce(
        `item:${item.id}:file`,
        `${paths.length === 1 ? "File" : "Files"} changed: ${shown}${more}`,
      );
    }
  }

  return { messages, seen: next };
}
