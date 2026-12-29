import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  decidedRound,
  extractGatewayPrompt,
  OpenAiChatRequestSchema,
  resolveGatewayModel,
  type Council,
  type OpenAiChatResponse,
  type OpenAiModelDescriptor,
} from "@chorus/core";
import type { z } from "zod";

import type { AuthServicePort, RpcCallerContext } from "@/domain/auth/authPort.js";
import type { CouncilRunOptions, CouncilServicePort } from "@/domain/council/councilPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import {
  extractAuthToken,
  httpStatusForError,
  PayloadTooLargeError,
  readBody,
  sendJson,
  tokenSource,
} from "./httpCodec.js";
import { councilOptions } from "./rpcAccess.js";
import { toWireError } from "./rpcRouter.js";

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const SSE_CHUNK_CHAR_LIMIT = 256;

export interface OpenAiGatewayDeps {
  readonly auth: AuthServicePort;
  readonly council?: CouncilServicePort;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly maxBodyBytes?: number;
}

interface OpenAiChatStreamChunk {
  readonly id: string;
  readonly object: "chat.completion.chunk";
  readonly created: number;
  readonly model: string;
  readonly choices: ReadonlyArray<{
    readonly index: number;
    readonly delta: { readonly role?: "assistant"; readonly content?: string };
    readonly finish_reason: "stop" | "length" | "error" | null;
  }>;
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
  };
  readonly uriel_meta?: OpenAiChatResponse["uriel_meta"];
}

/**
 * Handles OpenAI-compatible HTTP gateway endpoints exposing Uriel's Sakana Fugu and Council
 * multi-agent engines as callable models (`GET /v1/models` and `POST /v1/chat/completions`).
 */
export async function handleOpenAiGatewayRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: OpenAiGatewayDeps,
): Promise<boolean> {
  if (url.pathname !== "/v1/models" && url.pathname !== "/v1/chat/completions") {
    return false;
  }
  if (deps.council === undefined) {
    return false;
  }

  const token = extractAuthToken(req, url);
  const caller = token === null ? null : deps.auth.authenticateToken(token, tokenSource(req));
  if (caller === null) {
    sendGatewayError(res, 401, "unauthorized", "authentication_error", "Unauthorized");
    return true;
  }

  const method = req.method ?? "GET";
  if (url.pathname === "/v1/models") {
    if (method !== "GET") {
      sendMethodNotAllowed(res, "GET");
      return true;
    }
    handleListModels(res, deps.council, deps.now ?? (() => Date.now()));
    return true;
  }

  if (method !== "POST") {
    sendMethodNotAllowed(res, "POST");
    return true;
  }

  await handleChatCompletions(req, res, caller, {
    ...deps,
    council: deps.council,
    logger: deps.logger ?? getLogger("api.openaiGateway"),
    now: deps.now ?? (() => Date.now()),
    maxBodyBytes: deps.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
  });
  return true;
}

function handleListModels(
  res: ServerResponse,
  council: CouncilServicePort,
  now: () => number,
): void {
  const created = Math.floor(now() / 1000);
  const builtin: OpenAiModelDescriptor[] = [
    {
      id: "uriel/fugu",
      object: "model",
      created,
      owned_by: "uriel",
      description:
        "Sakana Fugu multi-agent synthesis (decompose, parallel voices, anonymous cross-check, verification loop, chair synthesis)",
    },
    {
      id: "uriel/council",
      object: "model",
      created,
      owned_by: "uriel",
      description: "Multi-voice council with anonymous peer cross-check and chair synthesis",
    },
    {
      id: "uriel/quick-poll",
      object: "model",
      created,
      owned_by: "uriel",
      description: "Parallel independent voice answers with chair agreement summary",
    },
    {
      id: "uriel/debate",
      object: "model",
      created,
      owned_by: "uriel",
      description: "Two opposing-lens voices over two rounds with chair verdict",
    },
  ];
  const groupModels: OpenAiModelDescriptor[] = council.listGroups().map((group) => ({
    id: `uriel/group/${group.id}`,
    object: "model",
    created,
    owned_by: "uriel",
    description: `Saved Uriel group "${group.name}" (${group.members.length} members)`,
  }));
  sendJson(res, 200, { object: "list", data: [...builtin, ...groupModels] });
}

async function handleChatCompletions(
  req: IncomingMessage,
  res: ServerResponse,
  caller: RpcCallerContext,
  deps: {
    auth: AuthServicePort;
    council: CouncilServicePort;
    logger: Logger;
    now: () => number;
    maxBodyBytes: number;
  },
): Promise<void> {
  let raw: Buffer;
  try {
    raw = await readBody(req, deps.maxBodyBytes);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendGatewayError(res, 413, "validation", "invalid_request_error", error.message, {
        connection: "close",
      });
      return;
    }
    throw error;
  }

  let body: unknown;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    sendGatewayError(res, 400, "validation", "invalid_request_error", "Invalid JSON body");
    return;
  }

  const parsed = OpenAiChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    sendGatewayError(res, 400, "validation", "invalid_request_error", formatZodError(parsed.error));
    return;
  }

  const resolved = resolveGatewayModel(parsed.data.model);
  const groupId = parsed.data.uriel_group_id ?? resolved.groupId;
  const { question, context } = extractGatewayPrompt(parsed.data.messages);

  const abortController = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) abortController.abort();
  };
  res.on("close", onClose);

  try {
    const [access] = councilOptions(caller, deps);
    if (parsed.data.stream) {
      await handleStreamingCompletion(res, {
        council: deps.council,
        logger: deps.logger,
        now: deps.now,
        requestedModel: parsed.data.model,
        question,
        context,
        projectId: parsed.data.uriel_project_id ?? null,
        groupId,
        format: resolved.format,
        access,
        signal: abortController.signal,
      });
      return;
    }

    const result = await deps.council.run(
      {
        question,
        context,
        projectId: parsed.data.uriel_project_id ?? null,
        groupId,
        format: resolved.format,
      },
      { ...access, signal: abortController.signal },
    );

    if (abortController.signal.aborted && res.destroyed) return;

    const response: OpenAiChatResponse = {
      id: `chatcmpl-${result.council.id}`,
      object: "chat.completion",
      created: Math.floor(deps.now() / 1000),
      model: parsed.data.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: formatGatewayAssistantContent(result.council),
          },
          finish_reason: result.council.status === "decided" ? "stop" : "error",
        },
      ],
      usage: {
        prompt_tokens: result.usage.inputTokens,
        completion_tokens: result.usage.outputTokens,
        total_tokens: result.usage.totalTokens,
      },
      uriel_meta: buildUrielMeta(result.council),
    };
    sendJson(res, 200, response);
  } catch (error) {
    if (abortController.signal.aborted && res.destroyed) return;
    const status = httpStatusForError(error);
    const wire = toWireError(error);
    if (status >= 500) {
      deps.logger.error("OpenAI gateway completion failed", { error });
    }
    sendGatewayError(res, status, wire.code, errorTypeForStatus(status), wire.message);
  } finally {
    res.off("close", onClose);
  }
}

async function handleStreamingCompletion(
  res: ServerResponse,
  params: {
    council: CouncilServicePort;
    logger: Logger;
    now: () => number;
    requestedModel: string;
    question: string;
    context: string | null;
    projectId: string | null;
    groupId: string | null;
    format: ReturnType<typeof resolveGatewayModel>["format"];
    access: CouncilRunOptions | undefined;
    signal: AbortSignal;
  },
): Promise<void> {
  const created = Math.floor(params.now() / 1000);
  let completionId = `chatcmpl-${randomUUID()}`;
  let sseStarted = false;

  const ensureSseStarted = (councilId?: string): void => {
    if (sseStarted || res.headersSent || res.writableEnded || res.destroyed) return;
    sseStarted = true;
    if (councilId !== undefined) {
      completionId = `chatcmpl-${councilId}`;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    writeSseChunk(res, {
      id: completionId,
      object: "chat.completion.chunk",
      created,
      model: params.requestedModel,
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    });
  };

  try {
    const result = await params.council.run(
      {
        question: params.question,
        context: params.context,
        projectId: params.projectId,
        groupId: params.groupId,
        format: params.format,
      },
      {
        ...params.access,
        signal: params.signal,
        onEvent: (event, state) => {
          if (params.signal.aborted || res.writableEnded || res.destroyed) return;
          if (event.type === "council.created") {
            ensureSseStarted(state.id);
          } else if (event.type !== "council.decision.recorded") {
            ensureSseStarted(state.id);
            res.write(`: uriel ${event.type} ${state.status}\n\n`);
          }
        },
      },
    );

    if (params.signal.aborted || res.writableEnded || res.destroyed) return;
    ensureSseStarted(result.council.id);

    const content = formatGatewayAssistantContent(result.council);
    for (const part of splitIntoSseParts(content, SSE_CHUNK_CHAR_LIMIT)) {
      writeSseChunk(res, {
        id: completionId,
        object: "chat.completion.chunk",
        created,
        model: params.requestedModel,
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
      });
    }

    writeSseChunk(res, {
      id: completionId,
      object: "chat.completion.chunk",
      created,
      model: params.requestedModel,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: result.council.status === "decided" ? "stop" : "error",
        },
      ],
      usage: {
        prompt_tokens: result.usage.inputTokens,
        completion_tokens: result.usage.outputTokens,
        total_tokens: result.usage.totalTokens,
      },
      uriel_meta: buildUrielMeta(result.council),
    });
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (error) {
    if (!sseStarted && !res.headersSent) {
      throw error;
    }
    if (res.writableEnded || res.destroyed) return;
    params.logger.error("OpenAI gateway stream failed mid-response", { error });
    const wire = toWireError(error);
    writeSseChunk(res, {
      id: completionId,
      object: "chat.completion.chunk",
      created,
      model: params.requestedModel,
      choices: [{ index: 0, delta: { content: wire.message }, finish_reason: "error" }],
    });
    res.write("data: [DONE]\n\n");
    res.end();
  }
}

export function buildUrielMeta(council: Council): NonNullable<OpenAiChatResponse["uriel_meta"]> {
  const round = decidedRound(council);
  const verification =
    round === null
      ? council.verifications.at(-1)
      : council.verifications.find((entry) => entry.round === round);
  return {
    councilId: council.id,
    format: council.format,
    agreement: council.decision?.block.agreement ?? null,
    confidence: council.decision?.block.confidence ?? null,
    voicesParticipated: new Set(council.answers.map((answer) => answer.seatId)).size,
    verificationPassed: verification?.block.passed ?? null,
  };
}

export function formatGatewayAssistantContent(council: Council): string {
  const decision = council.decision;
  if (decision === null) {
    return council.error ?? `Council "${council.id}" ended with status "${council.status}".`;
  }
  const { block } = decision;
  const sections: string[] = [block.recommendation];
  if (block.reasons.length > 0) {
    sections.push("", "## Reasons", ...block.reasons.map((reason) => `- ${reason}`));
  }
  if (block.dissent.length > 0) {
    sections.push(
      "",
      "## Dissent",
      ...block.dissent.map((entry) => `- Voice ${entry.label}: ${entry.point}`),
    );
  }
  if (block.openQuestions.length > 0) {
    sections.push("", "## Open Questions", ...block.openQuestions.map((q) => `- ${q}`));
  }
  if (block.nextSteps.length > 0) {
    sections.push("", "## Next Steps", ...block.nextSteps.map((step) => `- ${step}`));
  }
  return sections.join("\n");
}

function splitIntoSseParts(text: string, maxChars: number): string[] {
  if (text.length === 0) return [];
  const parts: string[] = [];
  for (let offset = 0; offset < text.length; offset += maxChars) {
    parts.push(text.slice(offset, offset + maxChars));
  }
  return parts;
}

function writeSseChunk(res: ServerResponse, chunk: OpenAiChatStreamChunk): void {
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  sendGatewayError(
    res,
    405,
    "method_not_allowed",
    "invalid_request_error",
    `Method not allowed; expected ${allow}`,
    { allow },
  );
}

function sendGatewayError(
  res: ServerResponse,
  status: number,
  code: string,
  type: string,
  message: string,
  extraHeaders?: Record<string, string>,
): void {
  sendJson(res, status, { error: { code, type, message } }, extraHeaders);
}

function errorTypeForStatus(status: number): string {
  if (status === 401) return "authentication_error";
  if (status >= 400 && status < 500) return "invalid_request_error";
  return "server_error";
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}
