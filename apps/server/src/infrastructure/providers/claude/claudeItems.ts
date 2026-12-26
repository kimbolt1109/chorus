import type { AdapterEvent, ItemStatus, TurnItem } from "@chorus/core";

import { finishTool, openTool, toolResultStatus } from "./claudeTools.js";
import { wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

type TextItem = Extract<TurnItem, { type: "assistant_message" | "reasoning" }>;
type SubagentItem = Extract<TurnItem, { type: "subagent" }>;

interface MessageBlocks {
  blocks: Map<number, TextItem>;
  active: number | undefined;
}

export class ClaudeItems {
  private readonly items = new Map<string, TurnItem>();
  private readonly messages = new Map<string, MessageBlocks>();
  private readonly activeMessages = new Map<string | undefined, string>();
  private readonly taskItems = new Map<string, string>();
  private readonly background = new Set<string>();
  private readonly seenAssistantFrames = new Set<string>();

  constructor(
    private readonly emit: (event: AdapterEvent) => void,
    private readonly newId: () => string,
    private readonly cwd: string | undefined,
  ) {}

  stream(frame: WireObject): boolean {
    const event = wireObject(frame.event);
    const parent = wireString(frame.parent_tool_use_id);
    const nativeId = wireString(frame.api_message_id);
    const id = nativeId ?? wireString(wireObject(event?.message)?.id);
    if (event?.type === "message_start") {
      this.activeMessages.set(parent, id ?? this.newId());
      return true;
    }
    const messageId = id ?? this.activeMessages.get(parent);
    if (messageId === undefined || event === undefined) return false;
    const message = this.message(messageId);

    if (event.type === "message_stop") {
      const abandoned = wireObject(frame.abandoned_blocks)?.from_block_index;
      for (const [index, block] of message.blocks) {
        if (!block.streaming) continue;
        const item: TextItem = {
          ...block,
          status: typeof abandoned === "number" && index >= abandoned ? "interrupted" : "completed",
          streaming: false,
        };
        message.blocks.set(index, item);
        this.upsert(item);
      }
      message.active = undefined;
      return true;
    }

    if (event.type === "message_delta" || event.type === "content_block_stop") return true;
    const index = event.index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return false;
    if (event.type === "content_block_start") {
      message.active = index;
      const block = wireObject(event.content_block);
      if (block?.type === "text" || block?.type === "thinking") {
        this.text(
          messageId,
          message,
          index,
          parent,
          block.type,
          wireString(block[block.type]) ?? "",
          true,
        );
      }
      return block !== undefined;
    }
    if (event.type === "content_block_delta") {
      const delta = wireObject(event.delta);
      const type =
        delta?.type === "text_delta"
          ? "text"
          : delta?.type === "thinking_delta"
            ? "thinking"
            : undefined;
      if (type === undefined)
        return delta?.type === "input_json_delta" || delta?.type === "signature_delta";
      const addition = wireString(delta?.[type]) ?? "";
      if (addition !== "") {
        message.active = index;
        this.text(
          messageId,
          message,
          index,
          parent,
          type,
          (message.blocks.get(index)?.text ?? "") + addition,
          true,
        );
      }
      return true;
    }
    return false;
  }

  assistant(frame: WireObject): boolean {
    if (frame.is_api_error_message === true || wireObject(frame.message)?.model === "<synthetic>")
      return true;
    const nativeMessage = wireObject(frame.message);
    if (!Array.isArray(nativeMessage?.content)) return false;
    const frameId = wireString(frame.uuid);
    if (frameId !== undefined) {
      if (this.seenAssistantFrames.has(frameId)) return true;
      this.seenAssistantFrames.add(frameId);
    }
    const parent = wireString(frame.parent_tool_use_id);
    const id =
      wireString(nativeMessage.id) ?? this.activeMessages.get(parent) ?? frameId ?? this.newId();
    const message = this.message(id);
    const content = wireObjects(nativeMessage.content);
    for (const [index, block] of content.entries()) {
      if (block.type === "text" || block.type === "thinking") {
        const value = wireString(block[block.type]) ?? "";
        const streamIndex = message.active;
        const previous = streamIndex === undefined ? undefined : message.blocks.get(streamIndex);
        const kind = block.type === "text" ? "assistant_message" : "reasoning";
        const hasActiveBlock = previous?.type === kind && previous.streaming;
        const completedIndex =
          content.length > 1
            ? index
            : hasActiveBlock
              ? streamIndex
              : [...message.blocks].find(
                  ([, entry]) => entry.type === kind && entry.text === value,
                )?.[0];
        const blockIndex =
          completedIndex ??
          (message.blocks.size === 0 ? 0 : Math.max(...message.blocks.keys()) + 1);
        this.text(id, message, blockIndex, parent, block.type, value, false);
      } else if (block.type === "tool_use") {
        const item = openTool(block, parent, this.cwd);
        if (item !== undefined && !this.items.has(item.id)) this.upsert(item);
      }
    }
    return true;
  }

  toolResults(frame: WireObject, interrupting: boolean): boolean {
    const message = wireObject(frame.message);
    if (frame.isReplay === true || typeof message?.content === "string") return true;
    if (!Array.isArray(message?.content)) return false;
    const results = wireObjects(message.content).filter((entry) => entry.type === "tool_result");
    for (const result of results) {
      const id = wireString(result.tool_use_id);
      const item = id === undefined ? undefined : this.items.get(id);
      if (item === undefined || item.status !== "running") continue;
      const metadata = wireObjects(frame.tool_result_meta).find((entry) => entry.id === id);
      const payload = results.length === 1 ? frame.tool_use_result : undefined;
      const status = toolResultStatus(result, metadata, payload, interrupting);
      if (item.type === "subagent" && this.background.has(item.id) && status === "completed")
        continue;
      this.upsert(finishTool(item, result, payload, status));
    }
    return true;
  }

  decline(toolUseId: unknown): void {
    const id = wireString(toolUseId);
    const item = id === undefined ? undefined : this.items.get(id);
    if (item?.status === "running") this.upsert({ ...item, status: "declined" });
  }

  task(frame: WireObject): boolean {
    const taskId = wireString(frame.task_id);
    if (taskId === undefined) return false;
    const patch = wireObject(frame.patch);
    const id = wireString(frame.tool_use_id) ?? this.taskItems.get(taskId) ?? taskId;
    const previous = this.items.get(id);
    if (previous !== undefined && previous.type !== "subagent") return true;
    if (frame.subtype !== "task_notification") this.taskItems.set(taskId, id);
    if (frame.is_backgrounded === true) this.background.add(id);
    const nativeStatus = patch?.status ?? frame.status;
    const status = this.taskStatus(nativeStatus, previous?.status);
    const base: SubagentItem = previous ?? {
      id,
      type: "subagent",
      name: wireString(frame.subagent_type) ?? "Claude subagent",
      description: "",
      status,
    };
    this.upsert({
      ...base,
      status,
      description: typeof frame.description === "string" ? frame.description : base.description,
      summary: typeof frame.summary === "string" ? frame.summary : base.summary,
    });
    if (frame.subtype === "task_notification") {
      for (const item of this.items.values()) {
        if (isToolAtWork(item) && this.worksFor(item, id)) this.upsert({ ...item, status });
      }
      this.background.delete(id);
      this.taskItems.delete(taskId);
    }
    return true;
  }

  finish(status: "completed" | "interrupted" | "failed", keepBackground: boolean): void {
    const outstandingTasks = new Set(keepBackground ? this.taskItems.values() : []);
    for (const item of this.items.values()) {
      if (keepBackground && this.background.has(item.id)) continue;
      // What a background agent is doing goes on after the turn, or waits for the owner's yes.
      if (keepBackground && isToolAtWork(item) && this.worksInBackground(item)) continue;
      if (item.status === "running" || item.status === "pending") {
        this.upsert(
          item.type === "assistant_message" || item.type === "reasoning"
            ? { ...item, status, streaming: false }
            : { ...item, status },
        );
      }
      if (!outstandingTasks.has(item.id)) this.items.delete(item.id);
    }
    if (!keepBackground) {
      this.background.clear();
      this.taskItems.clear();
    }
    this.messages.clear();
    this.activeMessages.clear();
    this.seenAssistantFrames.clear();
  }

  /** The agent an item belongs to, then the agent that started that one, and so on. */
  private agentsAbove(item: TurnItem): string[] {
    const agents: string[] = [];
    let above = item.parentItemId;
    while (above !== undefined && !agents.includes(above)) {
      agents.push(above);
      above = this.items.get(above)?.parentItemId;
    }
    return agents;
  }

  private worksInBackground(item: TurnItem): boolean {
    return this.agentsAbove(item).some((agent) => this.background.has(agent));
  }

  /** Whether the end of `agent` ends this item. One that goes on by itself outlives its starter. */
  private worksFor(item: TurnItem, agent: string): boolean {
    const chain = [item.id, ...this.agentsAbove(item)];
    const end = chain.indexOf(agent);
    return end > 0 && !chain.slice(0, end).some((id) => this.background.has(id));
  }

  private message(id: string): MessageBlocks {
    const existing = this.messages.get(id);
    if (existing !== undefined) return existing;
    const message = { blocks: new Map<number, TextItem>(), active: undefined };
    this.messages.set(id, message);
    return message;
  }

  private text(
    id: string,
    message: MessageBlocks,
    index: number,
    parent: string | undefined,
    type: "text" | "thinking",
    text: string,
    streaming: boolean,
  ): void {
    const prior = message.blocks.get(index);
    if (streaming && prior?.streaming === false) return;
    const item: TextItem = {
      id: prior?.id ?? (index === 0 ? id : id + ":" + index),
      type: type === "text" ? "assistant_message" : "reasoning",
      text,
      streaming,
      parentItemId: parent,
      status: streaming ? "running" : "completed",
    };
    if (prior?.text !== text || prior.streaming !== streaming) this.upsert(item);
    message.blocks.set(index, item);
  }

  private upsert(item: TurnItem): void {
    this.items.set(item.id, item);
    this.emit({ type: "item.updated", item });
  }

  private taskStatus(status: unknown, previous: ItemStatus | undefined): ItemStatus {
    if (status === "completed") return "completed";
    if (status === "failed") return "failed";
    if (status === "stopped" || status === "killed" || status === "cancelled") return "interrupted";
    return previous ?? "running";
  }
}

function isToolAtWork(item: TurnItem): boolean {
  return (
    item.status === "running" && item.type !== "assistant_message" && item.type !== "reasoning"
  );
}
