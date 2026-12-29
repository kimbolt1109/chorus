import type { AdapterEvent, Failure, ItemStatus, TokenUsage, TurnItem } from "@chorus/core";

import { failureText } from "@/infrastructure/providers/acp/redact.js";
import {
  textPreview,
  wireObject,
  wireObjects,
  wireString,
  type WireObject,
} from "@/infrastructure/providers/claude/claudeWire.js";

import { finishQwenTool, openQwenTool } from "./qwenTools.js";

type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" }>;

/** Tracks in-flight items and translates Qwen stream-json frames into AdapterEvents. */
export class QwenStreamTracker {
  /** The message each agent is writing, by the call that started it; undefined is the main one. */
  private readonly activeMessages = new Map<string | undefined, string>();
  private readonly items = new Map<string, TurnItem>();
  private readonly blockItems = new Map<string, TextItem>();

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly newId: () => string,
    private readonly cwd?: string,
  ) {}

  handleStreamEvent(frame: WireObject): void {
    const event = wireObject(frame.event);
    if (event === undefined) return;
    const parent = wireString(frame.parent_tool_use_id);
    const messageId =
      wireString(frame.api_message_id) ??
      wireString(wireObject(event.message)?.id) ??
      this.activeMessages.get(parent) ??
      this.newId();
    if (event.type === "message_start") {
      this.activeMessages.set(parent, messageId);
      return;
    }
    if (event.type === "message_stop") {
      for (const [key, item] of this.blockItems) {
        if (!key.startsWith(`${messageId}:`) || !item.streaming) continue;
        const done: TextItem = { ...item, status: "completed", streaming: false };
        this.blockItems.set(key, done);
        this.upsertItem(done);
      }
      return;
    }
    const index = typeof event.index === "number" ? event.index : 0;
    const blockKey = `${messageId}:${index}`;
    if (event.type === "content_block_start") {
      const block = wireObject(event.content_block);
      if (block?.type === "text" || block?.type === "thinking") {
        const text = wireString(block[block.type]) ?? "";
        this.upsertTextBlock(
          blockKey,
          index === 0 ? messageId : blockKey,
          block.type,
          text,
          true,
          parent,
        );
      }
      return;
    }
    if (event.type === "content_block_delta") {
      const delta = wireObject(event.delta);
      const kind =
        delta?.type === "text_delta"
          ? "text"
          : delta?.type === "thinking_delta"
            ? "thinking"
            : undefined;
      if (kind === undefined) return;
      const chunk = typeof delta?.[kind] === "string" ? delta[kind] : "";
      if (chunk === "") return;
      const prior = this.blockItems.get(blockKey);
      this.upsertTextBlock(
        blockKey,
        prior?.id ?? (index === 0 ? messageId : blockKey),
        kind,
        (prior?.text ?? "") + chunk,
        true,
        parent,
      );
    }
  }

  handleAssistant(frame: WireObject): void {
    const message = wireObject(frame.message);
    const parent = wireString(frame.parent_tool_use_id);
    if (message === undefined) {
      const text = wireString(frame.text) ?? wireString(frame.content);
      if (text !== undefined) {
        const id = this.activeMessages.get(parent) ?? this.newId();
        this.upsertTextBlock(`${id}:0`, id, "text", text, false, parent);
      }
      return;
    }
    const messageId = wireString(message.id) ?? this.activeMessages.get(parent) ?? this.newId();
    if (typeof message.content === "string") {
      this.upsertTextBlock(`${messageId}:0`, messageId, "text", message.content, false, parent);
      return;
    }
    for (const [index, block] of wireObjects(message.content).entries()) {
      const blockKey = `${messageId}:${index}`;
      if (block.type === "text" || block.type === "thinking") {
        const text = typeof block[block.type] === "string" ? block[block.type] : "";
        if (typeof text === "string") {
          const id = this.blockItems.get(blockKey)?.id ?? (index === 0 ? messageId : blockKey);
          this.upsertTextBlock(blockKey, id, block.type, text, false, parent);
        }
      } else if (block.type === "tool_use") {
        this.openToolBlock(block, parent);
      }
    }
  }

  openToolBlock(block: WireObject, parent = wireString(block.parent_tool_use_id)): void {
    const item = openQwenTool(block, parent, this.cwd);
    if (item !== undefined && !this.items.has(item.id)) {
      this.upsertItem(item);
    }
  }

  handleToolResults(frame: WireObject, interrupting: boolean): void {
    const message = wireObject(frame.message);
    if (message === undefined || typeof message.content === "string") return;
    for (const block of wireObjects(message.content)) {
      if (block.type !== "tool_result") continue;
      this.applyToolResult(block, interrupting, frame.tool_use_result);
    }
  }

  applyToolResult(block: WireObject, interrupting: boolean, payload?: unknown): void {
    const id = wireString(block.tool_use_id ?? block.id);
    const existing = id === undefined ? undefined : this.items.get(id);
    if (existing === undefined || existing.status !== "running") return;
    const status: ItemStatus = interrupting
      ? "interrupted"
      : block.is_error === true
        ? "failed"
        : "completed";
    this.upsertItem(finishQwenTool(existing, block, payload, status));
  }

  settleAll(status: "completed" | "interrupted" | "failed"): void {
    for (const item of this.items.values()) {
      const needsSettle =
        item.status === "running" ||
        item.status === "pending" ||
        ((item.type === "assistant_message" || item.type === "reasoning") && item.streaming);
      if (!needsSettle) continue;
      const settledStatus: ItemStatus =
        item.status === "running" || item.status === "pending" ? status : item.status;
      this.upsertItem(
        item.type === "assistant_message" || item.type === "reasoning"
          ? { ...item, status: settledStatus, streaming: false }
          : { ...item, status: settledStatus },
      );
    }
    this.items.clear();
    this.blockItems.clear();
    this.activeMessages.clear();
  }

  private upsertTextBlock(
    blockKey: string,
    id: string,
    kind: "text" | "thinking",
    text: string,
    streaming: boolean,
    parentItemId: string | undefined,
  ): void {
    const prior = this.blockItems.get(blockKey);
    if (streaming && prior?.streaming === false) return;
    const item: TextItem = {
      id,
      type: kind === "text" ? "assistant_message" : "reasoning",
      text,
      streaming,
      status: streaming ? "running" : "completed",
      ...(parentItemId === undefined ? {} : { parentItemId }),
    };
    this.blockItems.set(blockKey, item);
    if (prior?.text !== text || prior.streaming !== streaming || prior.status !== item.status) {
      this.upsertItem(item);
    }
  }

  private upsertItem(item: TurnItem): void {
    this.items.set(item.id, item);
    this.emit({ type: "item.updated", item });
  }
}

export function readQwenUsage(rawUsage: unknown): TokenUsage | undefined {
  const usage = wireObject(rawUsage);
  if (usage === undefined) return undefined;
  const input = nonNegInt(usage.input_tokens);
  const output = nonNegInt(usage.output_tokens);
  const cached = nonNegInt(usage.cache_read_input_tokens);
  const created = nonNegInt(usage.cache_creation_input_tokens);
  if (input === undefined && output === undefined) return undefined;
  return {
    inputTokens: (input ?? 0) + (cached ?? 0) + (created ?? 0),
    outputTokens: output ?? 0,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}

export function qwenResultFailure(frame: WireObject): Failure | undefined {
  const subtype = wireString(frame.subtype);
  const isError = frame.is_error === true || subtype?.startsWith("error") === true;
  if (!isError) return undefined;
  const errors = Array.isArray(frame.errors)
    ? frame.errors.filter((entry): entry is string => typeof entry === "string")
    : [];
  const rawMessage =
    wireString(frame.result) ??
    (errors.length > 0 ? errors.join("\n") : textPreview(frame.error || "Qwen turn failed."));
  const message = failureText(rawMessage);
  const status = frame.api_error_status;
  if (status === 401 || /\b(unauthorized|not logged in|invalid api key|auth)\b/i.test(message)) {
    return { class: "auth", message, retryable: false };
  }
  if (status === 429 || /\b(rate limit|usage limit|quota)\b/i.test(message)) {
    return { class: "usage_limit", message, retryable: true };
  }
  if (status === 404 || /\bmodel[ _-]?not[ _-]?found\b/i.test(message)) {
    return { class: "validation_error", message, retryable: false };
  }
  return { class: "provider_error", message, retryable: status === 529 };
}

function nonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
