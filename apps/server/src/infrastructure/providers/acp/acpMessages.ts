import { z } from "zod";

/** Wire shapes of the Agent Client Protocol (v1) that the adapter reads. Unknown keys are kept. */

const looseRecord = z.record(z.string(), z.unknown());

const AgentCapabilitiesSchema = z.looseObject({
  loadSession: z.boolean().optional(),
  promptCapabilities: z
    .looseObject({ image: z.boolean().optional(), embeddedContext: z.boolean().optional() })
    .optional(),
  mcpCapabilities: z
    .looseObject({ http: z.boolean().optional(), sse: z.boolean().optional() })
    .optional(),
  sessionCapabilities: looseRecord.optional(),
  _meta: looseRecord.optional(),
});

export const InitializeResultSchema = z.looseObject({
  protocolVersion: z.number().optional(),
  agentCapabilities: AgentCapabilitiesSchema.optional(),
  agentInfo: z
    .looseObject({ name: z.string().optional(), version: z.string().optional() })
    .optional(),
});

export const SessionSetupSchema = z.looseObject({
  sessionId: z.string().optional(),
  models: z
    .looseObject({
      currentModelId: z.string(),
      availableModels: z.array(z.looseObject({ modelId: z.string(), name: z.string().optional() })),
    })
    .optional(),
  modes: z
    .looseObject({
      currentModeId: z.string(),
      availableModes: z.array(z.looseObject({ id: z.string(), name: z.string().optional() })),
    })
    .optional(),
  configOptions: z.array(z.unknown()).optional(),
});
export type SessionSetup = z.infer<typeof SessionSetupSchema>;

export const ConfigOptionsResultSchema = z.looseObject({ configOptions: z.array(z.unknown()) });

export const PromptResultSchema = z.looseObject({
  stopReason: z.string(),
  usage: z
    .looseObject({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      cachedReadTokens: z.number().optional(),
    })
    .optional(),
});
export type PromptResult = z.infer<typeof PromptResultSchema>;

export const UpdateEnvelopeSchema = z.looseObject({
  sessionId: z.string(),
  update: z.looseObject({ sessionUpdate: z.string() }),
});

export const ContentChunkSchema = z.looseObject({
  content: z.looseObject({ type: z.string(), text: z.string().optional() }),
});

/** A tool_call or tool_call_update. Agents add their own keys (agy: `name`, `args`). */
export const ToolCallRecordSchema = z.looseObject({
  toolCallId: z.string(),
  title: z.string().optional(),
  kind: z.string().optional(),
  status: z.string().optional(),
  content: z.array(z.unknown()).optional(),
  locations: z.array(z.unknown()).optional(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
  name: z.string().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const PlanUpdateSchema = z.looseObject({
  entries: z.array(z.looseObject({ content: z.string(), status: z.string().optional() })),
});

export const UsageUpdateSchema = z.looseObject({ used: z.number(), size: z.number() });

export const PermissionRequestSchema = z.looseObject({
  sessionId: z.string(),
  toolCall: ToolCallRecordSchema,
  options: z.array(z.looseObject({ optionId: z.string(), name: z.string(), kind: z.string() })),
});
export type PermissionRequestParams = z.infer<typeof PermissionRequestSchema>;

/** What the adapter needs to know about the agent after `initialize`. */
export interface AgentFacts {
  name: string | null;
  version: string | null;
  canResume: boolean;
  canLoad: boolean;
  canFork: boolean;
  acceptsImages: boolean;
  advertisesHttpMcp: boolean;
  advertisesSystemPromptAppend: boolean;
}

function advertised(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

export function readAgentFacts(result: z.infer<typeof InitializeResultSchema>): AgentFacts {
  const caps = result.agentCapabilities;
  const session = caps?.sessionCapabilities ?? {};
  const antigravity = caps?._meta?.antigravity;
  const systemPrompt =
    typeof antigravity === "object" && antigravity !== null && "systemPrompt" in antigravity
      ? antigravity.systemPrompt
      : undefined;
  return {
    name: result.agentInfo?.name ?? null,
    version: result.agentInfo?.version ?? null,
    canResume: advertised(session.resume),
    canLoad: caps?.loadSession === true || advertised(session.load),
    canFork: advertised(session.fork),
    acceptsImages: caps?.promptCapabilities?.image === true,
    advertisesHttpMcp: caps?.mcpCapabilities?.http === true,
    advertisesSystemPromptAppend:
      typeof systemPrompt === "object" &&
      systemPrompt !== null &&
      "append" in systemPrompt &&
      systemPrompt.append === true,
  };
}
