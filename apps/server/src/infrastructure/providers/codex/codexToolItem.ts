import type { ItemStatus, TurnItem } from "@chorus/core";
import { z } from "zod";

import { relativeToFolder } from "@/infrastructure/providers/relativePath.js";
import { previewStart } from "@/infrastructure/providers/toolPreviews.js";
import {
  mediaMarker,
  resultFields,
  resultText,
  valueText,
} from "@/infrastructure/providers/toolResults.js";
import { mcpTitle, shortLine } from "@/infrastructure/providers/toolTitles.js";

interface WireItem {
  id: string;
  type: string;
  [field: string]: unknown;
}

const TOOL_KINDS = {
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

const mcpResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
});
const toolError = z.object({ message: z.string() });
const agentStates = z.record(z.string(), z.object({ message: z.string().nullish() }));
const webAction = z.object({
  query: z.string().nullish(),
  queries: z.array(z.string()).nullish(),
  url: z.string().nullish(),
  pattern: z.string().nullish(),
});

/** Codex's other tools as one generic row; undefined for an item type nobody knows. */
export function codexToolItem(
  item: WireItem,
  status: ItemStatus,
  cwd: string | undefined,
): TurnItem | undefined {
  if (!Object.hasOwn(TOOL_KINDS, item.type)) return undefined;
  const tool = string(item.tool) ?? string(item.name) ?? item.type;
  const server = string(item.server);
  const toolName = server === undefined ? tool : `${server}/${tool}`;
  const input = valueText(
    item.arguments ?? item.query ?? item.path ?? item.prompt ?? item.revisedPrompt,
  );
  return {
    id: item.id,
    type: "tool_call",
    status,
    kind: TOOL_KINDS[item.type as keyof typeof TOOL_KINDS],
    toolName,
    title: shortLine(titleOf(item, cwd)) ?? toolName,
    inputPreview: input === undefined ? undefined : previewStart(input),
    ...resultFields(toolResult(item)),
  };
}

function titleOf(item: WireItem, cwd: string | undefined): string | undefined {
  switch (item.type) {
    case "mcpToolCall":
      return mcpTitle(
        [item.server, item.tool].filter((part) => typeof part === "string").join(" "),
        item.arguments,
      );
    case "webSearch":
      return webTarget(item) || "Web search";
    case "imageView": {
      const path = string(item.path);
      return path && (relativeToFolder(path, cwd) || path);
    }
    case "collabAgentToolCall":
      return string(item.prompt);
    case "subAgentActivity":
      return [item.agentPath, item.kind].filter((part) => typeof part === "string").join(" ");
    case "enteredReviewMode":
      return item.review ? `Review of ${string(item.review)}` : "Review";
    case "exitedReviewMode":
      return "Review finished";
    default:
      return undefined;
  }
}

function webTarget(item: WireItem): string | undefined {
  const action = webAction.safeParse(item.action).data;
  if (action?.url) return action.pattern ? `${action.pattern} in ${action.url}` : action.url;
  return string(item.query) || action?.query || action?.queries?.join(", ");
}

function toolResult(item: WireItem): string | undefined {
  switch (item.type) {
    case "imageGeneration": {
      const base64 = string(item.result);
      return [base64 ? mediaMarker(undefined, base64) : undefined, string(item.savedPath)]
        .filter(Boolean)
        .join("\n");
    }
    case "collabAgentToolCall":
      return Object.values(agentStates.safeParse(item.agentsStates).data ?? {})
        .flatMap(({ message }) => message ?? [])
        .join("\n\n");
    case "exitedReviewMode":
      return string(item.review);
  }
  const mcp = mcpResult.safeParse(item.result).data;
  if (mcp !== undefined) return resultText(mcp.content) ?? valueText(mcp.structuredContent);
  return (
    resultText(item.result ?? item.output ?? item.contentItems) ??
    toolError.safeParse(item.error).data?.message ??
    valueText(item.error)
  );
}

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
