import { z } from "zod";

import type { CouncilFormat } from "./councilModel.js";

/**
 * OpenAI-compatible HTTP gateway contract ("Multi-Agent System as a Model", Sakana Fugu style).
 * External tools (Claude Code, Codex, OpenCode, Cursor, scripts) can point at Uriel's
 * `/v1/chat/completions` endpoint and call `uriel/fugu` or `uriel/council` as a single model.
 */

export const OpenAiChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.union([
    z.string(),
    z.array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
      }),
    ),
  ]),
});
export type OpenAiChatMessage = z.infer<typeof OpenAiChatMessageSchema>;

export const OpenAiChatRequestSchema = z.object({
  model: z.string().min(1).default("uriel/fugu"),
  messages: z.array(OpenAiChatMessageSchema).min(1),
  stream: z.boolean().optional().default(false),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  /** Optional Uriel extension: pick a specific project or saved group. */
  uriel_project_id: z.string().min(1).optional(),
  uriel_group_id: z.string().min(1).optional(),
});
export type OpenAiChatRequest = z.infer<typeof OpenAiChatRequestSchema>;

export const OpenAiModelDescriptorSchema = z.object({
  id: z.string().min(1),
  object: z.literal("model"),
  created: z.number().int(),
  owned_by: z.literal("uriel"),
  description: z.string().optional(),
});
export type OpenAiModelDescriptor = z.infer<typeof OpenAiModelDescriptorSchema>;

export const OpenAiChatResponseSchema = z.object({
  id: z.string().min(1),
  object: z.literal("chat.completion"),
  created: z.number().int(),
  model: z.string().min(1),
  choices: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      message: z.object({
        role: z.literal("assistant"),
        content: z.string(),
      }),
      finish_reason: z.enum(["stop", "length", "error"]),
    }),
  ),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
  }),
  uriel_meta: z
    .object({
      councilId: z.string(),
      format: z.string(),
      agreement: z.string().nullable(),
      confidence: z.string().nullable(),
      voicesParticipated: z.number().int().nonnegative(),
      verificationPassed: z.boolean().nullable(),
    })
    .optional(),
});
export type OpenAiChatResponse = z.infer<typeof OpenAiChatResponseSchema>;

export interface ResolvedGatewayModel {
  readonly format: CouncilFormat;
  readonly groupId: string | null;
}

/**
 * Maps an OpenAI model id (e.g. "uriel/fugu", "uriel/group/balanced") to Council parameters. Any
 * other id, a foreign one included, runs a plain council: a name Uriel does not know must not pick
 * the fugu loop, which costs the most.
 */
export function resolveGatewayModel(modelId: string): ResolvedGatewayModel {
  const trimmed = modelId.trim();
  const normalized = trimmed.toLowerCase();
  if (normalized.startsWith("uriel/group/")) {
    const groupId = trimmed.slice("uriel/group/".length).trim();
    if (groupId !== "") return { format: "fugu", groupId };
  }
  if (normalized === "uriel/fugu") {
    return { format: "fugu", groupId: null };
  }
  if (normalized === "uriel/quick-poll" || normalized === "uriel/poll") {
    return { format: "quick_poll", groupId: null };
  }
  if (normalized === "uriel/debate") {
    return { format: "debate", groupId: null };
  }
  return { format: "council", groupId: null };
}

/** Extracts plain prompt + context text from an OpenAI messages array. */
export function extractGatewayPrompt(messages: readonly OpenAiChatMessage[]): {
  question: string;
  context: string | null;
} {
  const toText = (content: OpenAiChatMessage["content"]): string => {
    if (typeof content === "string") return content;
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .filter((t) => t.length > 0)
      .join("\n");
  };

  const lastUserIndex = [...messages].map((m) => m.role).lastIndexOf("user");
  const question =
    lastUserIndex >= 0
      ? toText(messages[lastUserIndex]!.content).trim()
      : toText(messages[messages.length - 1]!.content).trim();

  const contextParts: string[] = [];
  messages.forEach((msg, index) => {
    if (index === lastUserIndex) return;
    const text = toText(msg.content).trim();
    if (text.length > 0) contextParts.push(`[${msg.role}]\n${text}`);
  });

  return {
    question: question || "Help with the preceding context.",
    context: contextParts.length > 0 ? contextParts.join("\n\n") : null,
  };
}
