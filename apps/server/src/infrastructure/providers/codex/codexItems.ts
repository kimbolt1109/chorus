import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";
import { z } from "zod";

import { unwrapShellCommand } from "@/infrastructure/providers/shellCommand.js";
import {
  previewEnd,
  previewStart,
  PREVIEW_MAX,
  resultFields,
} from "@/infrastructure/providers/toolPreviews.js";
import { mediaMarker, resultText, valueText } from "@/infrastructure/providers/toolResults.js";

import { patchChanges } from "./codexPatch.js";

type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" | "todo_list" }>;

// ThreadItem is an open tagged union. Only fields used by Chorus are interpreted.
const itemFrame = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  status: z.string().optional(),
});
const deltaFrame = z.object({ itemId: z.string().min(1), delta: z.string() });
const planSteps = z.array(z.object({ step: z.string(), status: z.string() }));

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The whole command. Codex's `actions` are a short form for display that can leave out what
 * follows a pipe, so they are used only when it sends no command.
 */
export function commandText(command: unknown, actions: unknown): string {
  const text = string(command);
  if (text) return unwrapShellCommand(text);
  const parsed = z.array(z.object({ command: z.string() })).safeParse(actions);
  return parsed.data?.map(({ command }) => command).join("\n") || "Codex command";
}

function statusOf(status: string | undefined, completed: boolean): ItemStatus {
  if (status === "failed" || status === "declined" || status === "interrupted") return status;
  return completed || status === "completed" ? "completed" : "running";
}

function textItem(id: string, type: TextItem["type"], text: string, status: ItemStatus): TextItem {
  return type === "todo_list"
    ? {
        id,
        type,
        status,
        entries:
          text === ""
            ? []
            : [{ text, status: status === "completed" ? "completed" : "in_progress" }],
      }
    : { id, type, status, text, streaming: status === "running" };
}

const toolKinds = {
  webSearch: "web_search",
  imageView: "read",
  mcpToolCall: "mcp",
  functionCallOutput: "other",
  dynamicToolCall: "other",
  collabAgentToolCall: "other",
  subAgentActivity: "other",
  sleep: "other",
  imageGeneration: "other",
  enteredReviewMode: "other",
  exitedReviewMode: "other",
  hookPrompt: "other",
  contextCompaction: "other",
} as const;

export function itemSnapshot(
  raw: unknown,
  completed: boolean,
  previous?: TurnItem,
  accumulatedOutput?: CommandOutput,
): TurnItem | undefined {
  const { data: item } = itemFrame.safeParse(raw);
  if (item === undefined) return undefined;
  const { id } = item;
  const status = statusOf(item.status, completed);
  switch (item.type) {
    case "userMessage": {
      const content = z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .safeParse(item.content).data;
      if (content === undefined) return undefined;
      return {
        id,
        type: "user_message",
        status: "completed",
        text: content
          .filter(({ type }) => type === "text")
          .map(({ text }) => text ?? "")
          .join("\n"),
        attachments: [],
      };
    }
    case "agentMessage":
      return textItem(
        id,
        "assistant_message",
        string(item.text) || (previous?.type === "assistant_message" ? previous.text : ""),
        status,
      );
    case "reasoning": {
      const summary = z.array(z.string()).safeParse(item.summary).data?.join("\n\n");
      const content = z.array(z.string()).safeParse(item.content).data?.join("\n\n");
      return textItem(
        id,
        "reasoning",
        summary || content || (previous?.type === "reasoning" ? previous.text : ""),
        status,
      );
    }
    case "plan":
      return textItem(
        id,
        "todo_list",
        string(item.text) ||
          (previous?.type === "todo_list" ? (previous.entries[0]?.text ?? "") : ""),
        status,
      );
    case "commandExecution": {
      const command = previous?.type === "command" ? previous : undefined;
      const output = commandOutput(string(item.aggregatedOutput), accumulatedOutput);
      return {
        id,
        type: "command",
        status,
        command:
          item.command == null && item.commandActions == null
            ? (command?.command ?? "Codex command")
            : commandText(item.command, item.commandActions),
        cwd: string(item.cwd) ?? command?.cwd,
        exitCode: z.number().int().safeParse(item.exitCode).data ?? command?.exitCode,
        outputPreview: output?.tail ?? command?.outputPreview,
        outputTruncated:
          output === undefined ? (command?.outputTruncated ?? false) : output.length > PREVIEW_MAX,
      };
    }
    case "fileChange": {
      const changes =
        patchChanges(item.changes) ??
        (previous?.type === "file_change" ? previous.changes : undefined);
      return changes === undefined ? undefined : { id, type: "file_change", status, changes };
    }
    default: {
      if (!Object.hasOwn(toolKinds, item.type)) return undefined;
      const kind = toolKinds[item.type as keyof typeof toolKinds];
      const tool = string(item.tool) ?? string(item.name) ?? item.type;
      const server = string(item.server);
      const toolName = server === undefined ? tool : `${server}/${tool}`;
      const input = valueText(item.arguments ?? item.query ?? item.path ?? item.revisedPrompt);
      return {
        id,
        type: "tool_call",
        status,
        kind,
        toolName,
        title: kind === "web_search" ? "Web search" : toolName,
        inputPreview: input === undefined ? undefined : previewStart(input),
        ...resultFields(toolResult(item)),
      };
    }
  }
}

const mcpResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
});
const toolError = z.object({ message: z.string() });

function toolResult(item: z.infer<typeof itemFrame>): string | undefined {
  if (item.type === "imageGeneration") {
    const base64 = string(item.result);
    return [base64 ? mediaMarker(undefined, base64) : undefined, string(item.savedPath)]
      .filter(Boolean)
      .join("\n");
  }
  const mcp = mcpResult.safeParse(item.result).data;
  if (mcp !== undefined) return resultText(mcp.content) ?? valueText(mcp.structuredContent);
  return (
    resultText(item.result ?? item.output ?? item.contentItems) ??
    toolError.safeParse(item.error).data?.message ??
    valueText(item.error)
  );
}

/** A command's output so far: its full length, and only the end that a preview shows. */
interface CommandOutput {
  tail: string;
  length: number;
}

function commandOutput(
  aggregate: string | undefined,
  accumulated: CommandOutput | undefined,
): CommandOutput | undefined {
  return aggregate !== undefined && aggregate.length >= (accumulated?.length ?? 0)
    ? { tail: previewEnd(aggregate), length: aggregate.length }
    : accumulated;
}

export class CodexItems {
  private readonly items = new Map<string, TurnItem>();
  private readonly output = new Map<string, CommandOutput>();
  private todoId?: string;

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly newId: () => string,
  ) {}

  get(id: string): TurnItem | undefined {
    return this.items.get(id);
  }

  update(method: string, params: Record<string, unknown>): boolean {
    switch (method) {
      case "item/started":
      case "item/updated":
      case "item/completed": {
        const raw = itemFrame.safeParse(params.item).data;
        if (raw === undefined) return false;
        const { id } = raw;
        if (raw.type === "commandExecution") {
          const output = commandOutput(string(raw.aggregatedOutput), this.output.get(id));
          if (output !== undefined) this.output.set(id, output);
        }
        const item = itemSnapshot(
          raw,
          method === "item/completed",
          this.items.get(id),
          this.output.get(id),
        );
        if (item === undefined) return false;
        this.put(item);
        return true;
      }
      case "item/agentMessage/delta":
        return this.textDelta(params, "assistant_message");
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        return this.textDelta(params, "reasoning");
      case "item/plan/delta":
        return this.textDelta(params, "todo_list");
      case "item/commandExecution/outputDelta":
        return this.outputDelta(params, true);
      case "item/fileChange/outputDelta":
        return this.outputDelta(params, false);
      case "item/fileChange/patchUpdated": {
        const id = string(params.itemId);
        const changes = patchChanges(params.changes);
        if (id === undefined || changes === undefined) return false;
        this.put({
          id,
          type: "file_change",
          changes,
          status: this.items.get(id)?.status ?? "running",
        });
        return true;
      }
      case "turn/plan/updated": {
        const plan = planSteps.safeParse(params.plan).data;
        if (plan === undefined) return false;
        this.todoId ??= this.newId();
        const entries = plan.map(({ step, status }) => ({
          text: step,
          status:
            status === "completed"
              ? ("completed" as const)
              : status === "inProgress"
                ? ("in_progress" as const)
                : ("pending" as const),
        }));
        this.put({
          id: this.todoId,
          type: "todo_list",
          entries,
          status: entries.every(({ status }) => status === "completed") ? "completed" : "running",
        });
        return true;
      }
      default:
        return false;
    }
  }

  notice(text: string): void {
    this.put({ id: this.newId(), type: "notice", status: "completed", level: "warning", text });
  }

  settle(status: "completed" | "failed" | "interrupted"): void {
    for (const item of this.items.values()) {
      if (item.status !== "running" && item.status !== "pending") continue;
      this.put(
        item.type === "assistant_message" || item.type === "reasoning"
          ? { ...item, status, streaming: false }
          : { ...item, status },
      );
    }
  }

  private put(item: TurnItem): void {
    this.items.set(item.id, item);
    this.emit({ type: "item.updated", item });
  }

  private textDelta(params: unknown, type: TextItem["type"]): boolean {
    const { data } = deltaFrame.safeParse(params);
    if (data === undefined) return false;
    const item = this.items.get(data.itemId);
    if (item !== undefined && item.status !== "running" && item.status !== "pending") return true;
    let previous = "";
    if (item?.type === "assistant_message" || item?.type === "reasoning") previous = item.text;
    if (item?.type === "todo_list") previous = item.entries[0]?.text ?? "";
    const text = previous + data.delta;
    this.put(textItem(data.itemId, type, text, "running"));
    return true;
  }

  private outputDelta(params: unknown, isCommand: boolean): boolean {
    const { data } = deltaFrame.safeParse(params);
    if (data === undefined) return false;
    const { itemId: id, delta } = data;
    this.emit({ type: "output.delta", itemId: id, text: delta });
    if (!isCommand) return true;
    const previous = this.output.get(id);
    const length = (previous?.length ?? 0) + delta.length;
    this.output.set(id, { tail: previewEnd((previous?.tail ?? "") + delta), length });
    const item = this.items.get(id);
    if (item?.type === "command") {
      this.put({
        ...item,
        outputPreview: previewEnd((item.outputPreview ?? "") + delta),
        outputTruncated: length > PREVIEW_MAX,
      });
    }
    return true;
  }
}
