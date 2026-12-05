import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";
import { z } from "zod";

import { redactText, safePreview } from "./codexFailure.js";

type FileChange = Extract<TurnItem, { type: "file_change" }>;
type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" | "todo_list" }>;
const PREVIEW_LIMIT = 16_384;

// ThreadItem is an open tagged union. Only fields used by Chorus are interpreted.
const itemFrame = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  status: z.string().optional(),
});
const deltaFrame = z.object({ itemId: z.string().min(1), delta: z.string() });
const planSteps = z.array(z.object({ step: z.string(), status: z.string() }));
const changeArray = z.array(
  z.object({
    path: z.string(),
    kind: z.object({ type: z.string(), move_path: z.string().nullish() }),
    diff: z.string().optional(),
  }),
);

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function commandText(command: unknown, actions: unknown): string {
  const parsed = z.array(z.object({ command: z.string() })).safeParse(actions);
  return redactText(
    parsed.data?.map(({ command }) => command).join("\n") || string(command) || "Codex command",
  );
}

export function patchChanges(value: unknown): FileChange["changes"] | undefined {
  return changeArray
    .safeParse(value)
    .data?.flatMap<FileChange["changes"][number]>(({ path, kind, diff }) => {
      const common = {
        path: redactText(path),
        diff: diff === undefined ? undefined : redactText(diff),
      };
      switch (kind.type) {
        case "add":
        case "delete":
          return [{ ...common, kind: kind.type }];
        case "update":
          return kind.move_path == null
            ? [{ ...common, kind: "modify" }]
            : [{ ...common, kind: "rename", movePath: redactText(kind.move_path) }];
        default:
          return [];
      }
    });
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
        text: redactText(
          content
            .filter(({ type }) => type === "text")
            .map(({ text }) => text ?? "")
            .join("\n"),
        ),
        attachments: [],
      };
    }
    case "agentMessage":
      return textItem(
        id,
        "assistant_message",
        redactText(
          string(item.text) || (previous?.type === "assistant_message" ? previous.text : ""),
        ),
        status,
      );
    case "reasoning": {
      const summary = z.array(z.string()).safeParse(item.summary).data?.join("\n\n");
      const content = z.array(z.string()).safeParse(item.content).data?.join("\n\n");
      return textItem(
        id,
        "reasoning",
        redactText(summary || content || (previous?.type === "reasoning" ? previous.text : "")),
        status,
      );
    }
    case "plan":
      return textItem(
        id,
        "todo_list",
        redactText(
          string(item.text) ||
            (previous?.type === "todo_list" ? (previous.entries[0]?.text ?? "") : ""),
        ),
        status,
      );
    case "commandExecution": {
      const command = previous?.type === "command" ? previous : undefined;
      const output = string(item.aggregatedOutput);
      const safeOutput = output == null ? undefined : redactText(output);
      const cwd = string(item.cwd);
      return {
        id,
        type: "command",
        status,
        command:
          item.command == null && item.commandActions == null
            ? (command?.command ?? "Codex command")
            : commandText(item.command, item.commandActions),
        cwd: cwd === undefined ? command?.cwd : redactText(cwd),
        exitCode: z.number().int().safeParse(item.exitCode).data ?? command?.exitCode,
        outputPreview: safeOutput?.slice(-PREVIEW_LIMIT) ?? command?.outputPreview,
        outputTruncated:
          safeOutput === undefined
            ? (command?.outputTruncated ?? false)
            : safeOutput.length > PREVIEW_LIMIT,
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
      const toolName = redactText(server === undefined ? tool : `${server}/${tool}`);
      return {
        id,
        type: "tool_call",
        status,
        kind,
        toolName,
        title: kind === "web_search" ? "Web search" : toolName,
        inputPreview: safePreview(item.arguments ?? item.query ?? item.path),
        resultPreview: safePreview(item.result ?? item.output ?? item.contentItems ?? item.error),
      };
    }
  }
}

export class CodexItems {
  private readonly items = new Map<string, TurnItem>();
  private readonly text = new Map<string, string>();
  private readonly outputLine = new Map<string, string>();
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
        const id = itemFrame.safeParse(params.item).data?.id;
        if (id === undefined) return false;
        if (method === "item/completed") this.flushOutput(id);
        const item = itemSnapshot(params.item, method === "item/completed", this.items.get(id));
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
      case "item/fileChange/outputDelta":
        return this.outputDelta(params);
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
          text: redactText(step),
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
    for (const id of this.outputLine.keys()) this.flushOutput(id);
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
    const initial =
      item?.type === "assistant_message" || item?.type === "reasoning" ? item.text : "";
    const text = (this.text.get(data.itemId) ?? initial) + data.delta;
    this.text.set(data.itemId, text);
    this.put(textItem(data.itemId, type, redactText(text), "running"));
    return true;
  }

  private outputDelta(params: unknown): boolean {
    const { data } = deltaFrame.safeParse(params);
    if (data === undefined) return false;
    const text = (this.outputLine.get(data.itemId) ?? "") + data.delta;
    const newline = text.lastIndexOf("\n") + 1;
    this.outputLine.set(data.itemId, text.slice(newline));
    if (newline > 0) this.appendOutput(data.itemId, text.slice(0, newline));
    return true;
  }

  private flushOutput(id: string): void {
    const pending = this.outputLine.get(id);
    this.outputLine.delete(id);
    if (pending) this.appendOutput(id, pending);
  }

  private appendOutput(id: string, text: string): void {
    const safe = redactText(text);
    this.emit({ type: "output.delta", itemId: id, text: safe });
    const item = this.items.get(id);
    if (item?.type !== "command") return;
    const output = (item.outputPreview ?? "") + safe;
    this.put({
      ...item,
      outputPreview: output.slice(-PREVIEW_LIMIT),
      outputTruncated: item.outputTruncated || output.length > PREVIEW_LIMIT,
    });
  }
}
