import type { ItemStatus, TurnItem } from "@chorus/core";

import { previewEnd, previewStart, PREVIEW_MAX } from "@/infrastructure/providers/toolPreviews.js";
import {
  failureFields,
  resultFields,
  resultText,
  valueText,
} from "@/infrastructure/providers/toolResults.js";
import { mcpTitle, targetTitle } from "@/infrastructure/providers/toolTitles.js";
import {
  renderDiff,
  type BoundedDiff,
  type DiffHunk,
} from "@/infrastructure/providers/unifiedDiff.js";

import { textPreview, wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

const TOOL_KINDS: Record<string, "read" | "search" | "fetch" | "web_search"> = {
  Read: "read",
  Grep: "search",
  Glob: "search",
  WebFetch: "fetch",
  WebSearch: "web_search",
};

const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/** True for the tools that run a command line in `input.command`. */
export function isShellTool(name: string): boolean {
  return SHELL_TOOLS.has(name);
}

export function openTool(
  block: WireObject,
  parentItemId: string | undefined,
  cwd?: string,
): TurnItem | undefined {
  const id = wireString(block.id);
  const name = wireString(block.name);
  const input = wireObject(block.input);
  if (id === undefined || name === undefined || input === undefined) return undefined;
  const base = { id, status: "running" as const, parentItemId };
  const description = wireString(input.description);
  if (isShellTool(name)) {
    return {
      ...base,
      type: "command",
      command: textPreview(input.command),
      outputTruncated: false,
    };
  }
  switch (name) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit": {
      const path = wireString(input.file_path) ?? wireString(input.notebook_path);
      const paths = new Set(
        path === undefined
          ? wireObjects(input.edits).flatMap((edit) => wireString(edit.file_path) ?? [])
          : [path],
      );
      return {
        ...base,
        type: "file_change",
        changes: [...paths].map((path) => ({ path, kind: "modify" })),
      };
    }
    case "TodoWrite":
      return {
        ...base,
        type: "todo_list",
        entries: wireObjects(input.todos).flatMap(({ content, status }) => {
          const text = wireString(content);
          return text !== undefined &&
            (status === "pending" || status === "in_progress" || status === "completed")
            ? [{ text, status }]
            : [];
        }),
      };
    case "Agent":
    case "Task":
      return {
        ...base,
        type: "subagent",
        name: wireString(input.subagent_type) ?? name,
        description: description ?? wireString(input.prompt) ?? name,
      };
    case "ExitPlanMode":
      return {
        ...base,
        type: "proposed_plan",
        markdown: textPreview(input.plan ?? input.markdown),
      };
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      const kind =
        mcp !== null
          ? "mcp"
          : Object.hasOwn(TOOL_KINDS, name)
            ? (TOOL_KINDS[name] ?? "other")
            : "other";
      const target =
        mcp !== null ? mcpTitle(`${mcp[1]} ${mcp[2]}`, input) : targetTitle(kind, input, cwd);
      return {
        ...base,
        type: "tool_call",
        kind,
        toolName: name,
        title: target ?? description ?? name,
        inputPreview: previewStart(valueText(input) ?? ""),
      };
    }
  }
}

/** Claude Code writes the code before the output of a command that did not succeed, nowhere else. */
function writtenExitCode(text: string, status: ItemStatus): string | undefined {
  return status === "completed" ? undefined : /^Exit code (\d+)\b/.exec(text)?.[1];
}

export function finishTool(
  item: TurnItem,
  result: WireObject,
  payload: unknown,
  status: ItemStatus,
): TurnItem {
  const structured = wireObject(payload);
  const text = resultText(result.content) ?? "";
  if (item.type === "command") {
    const commandOutput = [structured?.stdout, structured?.stderr].filter(
      (entry): entry is string => typeof entry === "string" && entry !== "",
    );
    const preview = commandOutput.length === 0 ? text : commandOutput.join("\n");
    const exitCode = structured?.exitCode ?? structured?.exit_code;
    const reportedCode =
      typeof exitCode === "number" && Number.isSafeInteger(exitCode)
        ? exitCode
        : writtenExitCode(text, status);
    return {
      ...item,
      status,
      exitCode:
        reportedCode === undefined
          ? status === "completed"
            ? 0
            : undefined
          : Number(reportedCode),
      outputPreview: preview === "" ? undefined : previewEnd(preview),
      outputTruncated: preview.length > PREVIEW_MAX,
    };
  }
  if (item.type === "file_change" && status === "completed" && structured !== undefined) {
    const resultPath = wireString(structured.filePath);
    return {
      ...item,
      status,
      changes: item.changes.map((change) =>
        resultPath !== change.path
          ? change
          : {
              ...change,
              kind: structured.type === "create" ? "add" : change.kind,
              ...editDiff(change.path, structured),
            },
      ),
    };
  }
  if (item.type === "file_change" && (status === "failed" || status === "declined")) {
    return { ...item, status, ...failureFields(text.replace(/<\/?tool_use_error>/g, "")) };
  }
  if (item.type === "tool_call") {
    return { ...item, status, ...resultFields(text) };
  }
  return { ...item, status };
}

function editDiff(path: string, result: WireObject): { diff?: string; diffTruncated?: boolean } {
  const bounded = patchDiff(path, result) ?? createdDiff(path, result);
  if (bounded === undefined) return {};
  return { diff: bounded.diff, ...(bounded.truncated ? { diffTruncated: true } : {}) };
}

function patchDiff(path: string, result: WireObject): BoundedDiff | undefined {
  const hunks = wireObjects(result.structuredPatch).flatMap<DiffHunk>((hunk) => {
    const { oldStart, oldLines, newStart, newLines, lines } = hunk;
    return isLineNumber(oldStart) &&
      isLineNumber(oldLines) &&
      isLineNumber(newStart) &&
      isLineNumber(newLines) &&
      Array.isArray(lines) &&
      lines.every((line) => typeof line === "string")
      ? [{ oldStart, oldLines, newStart, newLines, lines }]
      : [];
  });
  return hunks.length === 0 ? undefined : renderDiff(`--- ${path}\n+++ ${path}\n`, hunks);
}

function createdDiff(path: string, result: WireObject): BoundedDiff | undefined {
  if (result.type !== "create" || typeof result.content !== "string" || result.content === "")
    return undefined;
  const content = result.content.split("\n");
  const hasNewline = content.at(-1) === "";
  if (hasNewline) content.pop();
  const lines = content.map((line) => "+" + line);
  if (!hasNewline) lines.push("\\ No newline at end of file");
  return renderDiff(`--- /dev/null\n+++ ${path}\n`, [
    { oldStart: 0, oldLines: 0, newStart: 1, newLines: content.length, lines },
  ]);
}

function isLineNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function toolResultStatus(
  result: WireObject,
  metadata: WireObject | undefined,
  payload: unknown,
  interrupting: boolean,
): ItemStatus {
  if (wireObject(payload)?.interrupted === true || (interrupting && result.is_error === true))
    return "interrupted";
  const decision = wireObject(metadata?.permission_decision);
  if (
    decision?.decision === "reject" ||
    decision?.non_execution_kind === "user-rejected" ||
    decision?.non_execution_kind === "permission-rule"
  )
    return "declined";
  return result.is_error === true ? "failed" : "completed";
}
