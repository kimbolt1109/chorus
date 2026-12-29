import type { ItemStatus, TurnItem } from "@chorus/core";

import { finishTool, openTool } from "@/infrastructure/providers/claude/claudeTools.js";
import {
  wireObject,
  wireObjects,
  wireString,
  type WireObject,
} from "@/infrastructure/providers/claude/claudeWire.js";
import { previewStart } from "@/infrastructure/providers/toolPreviews.js";
import { resultText, valueText } from "@/infrastructure/providers/toolResults.js";

/** Qwen 1.0 names its tools as Claude does; these are the names of the 0.x versions. */
const SHARED_NAMES: Record<string, string> = {
  run_shell_command: "Bash",
  read_file: "Read",
  edit: "Edit",
  replace: "Edit",
  write_file: "Write",
  grep_search: "Grep",
  search_file_content: "Grep",
  glob: "Glob",
  todo_write: "TodoWrite",
  agent: "Agent",
  task: "Agent",
  web_fetch: "WebFetch",
};

const REPORTED_CODE = /^\nExit Code: (\d+)\nSignal: /;
const ONLY_CODE =
  /^(?:Command exited with code:|PowerShell command exited with code) (\d+)\.?(?:\n|$)/;

export function openQwenTool(
  block: WireObject,
  parentItemId: string | undefined,
  cwd: string | undefined,
): TurnItem | undefined {
  const sent = wireString(block.name) ?? "";
  const input = wireObject(block.input);
  const name = Object.hasOwn(SHARED_NAMES, sent) ? SHARED_NAMES[sent] : sent;
  const item = openTool(
    { ...block, name, input: input && sharedInput(sent, input) },
    parentItemId,
    cwd,
  );
  return item?.type === "tool_call"
    ? { ...item, inputPreview: previewStart(valueText(input) ?? "") }
    : item;
}

export function finishQwenTool(
  item: TurnItem,
  result: WireObject,
  payload: unknown,
  status: ItemStatus,
): TurnItem {
  const code =
    item.type === "command" ? exitCodeOf(resultText(result.content) ?? "", status) : undefined;
  return finishTool(
    item,
    result,
    code === undefined ? payload : { exitCode: code, ...wireObject(payload) },
    status,
  );
}

/**
 * Qwen words the exit code in its own ways: 0.x can end a result with a report, and a command
 * without output has a sentence as its result. The command's own output can hold such lines too,
 * so they count only in those places.
 */
function exitCodeOf(text: string, status: ItemStatus): number | undefined {
  const report = text.slice(Math.max(text.lastIndexOf("\nExit Code: "), 0));
  const code = REPORTED_CODE.exec(report)?.[1] ?? ONLY_CODE.exec(text)?.[1];
  if (code !== undefined) return Number(code);
  return status === "completed" ? 0 : undefined;
}

function sharedInput(name: string, input: WireObject): WireObject {
  switch (name) {
    case "read_file": {
      const offset = typeof input.offset === "number" ? { offset: input.offset + 1 } : {};
      return { ...input, file_path: input.file_path ?? input.absolute_path, ...offset };
    }
    case "TodoWrite":
    case "todo_write":
      return {
        ...input,
        todos: wireObjects(input.todos).map((todo) => ({
          content: todo.content ?? todo.description,
          status: todo.status === "blocked" ? "pending" : todo.status,
        })),
      };
    default:
      return input;
  }
}
