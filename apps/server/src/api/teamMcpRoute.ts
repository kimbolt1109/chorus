import type { IncomingMessage, ServerResponse } from "node:http";

import { AppError } from "@chorus/core";

import type { TeamBridgePort } from "@/domain/teams/teamPorts.js";
import { TEAM_TOOLS_INSTRUCTIONS } from "@/domain/teams/teamTools.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { PayloadTooLargeError, readBody, sendJson } from "./httpCodec.js";

const WELL_KNOWN_PREFIX = "/.well-known/oauth-protected-resource";
const MCP_TEAM_PREFIX = "/mcp/team/";
const MAX_MCP_BODY_BYTES = 1024 * 1024;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = { name: "chorus-team", version: "0.1.0" };

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

type JsonRpcId = string | number | null;

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined) return false;
  return LOOPBACK_ADDRESSES.has(remoteAddress.trim().toLowerCase());
}

export async function handleTeamMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  teamBridge: TeamBridgePort | undefined,
  logger: Logger = getLogger("api.teamMcpRoute"),
): Promise<boolean> {
  if (isWellKnownOauthPath(url.pathname)) {
    sendJson(res, 404, { error: "not_found" });
    return true;
  }

  if (url.pathname !== "/mcp/team" && !url.pathname.startsWith(MCP_TEAM_PREFIX)) {
    return false;
  }

  // ADR 009: enforce loopback BEFORE any token check or body read.
  if (!isLoopbackAddress(req.socket?.remoteAddress)) {
    sendJson(res, 404, { error: "not_found" });
    return true;
  }

  const token = extractAgentToken(url.pathname);
  if (token === null || teamBridge === undefined || !teamBridge.isValidToken(token)) {
    sendJson(res, 404, { error: "not_found" });
    return true;
  }

  const method = req.method ?? "GET";
  if (method === "DELETE") {
    res.writeHead(204);
    res.end();
    return true;
  }
  if (method !== "POST") {
    res.writeHead(405, { allow: "POST, DELETE" });
    res.end();
    return true;
  }

  await handleMcpPost(req, res, token, teamBridge, logger);
  return true;
}

async function handleMcpPost(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  teamBridge: TeamBridgePort,
  logger: Logger,
): Promise<void> {
  let raw: Buffer;
  try {
    raw = await readBody(req, MAX_MCP_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(res, 413, jsonRpcError(null, -32600, error.message), { connection: "close" });
      return;
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    sendJson(res, 400, jsonRpcError(null, -32700, "Parse error"));
    return;
  }

  if (!isRecord(parsed) || typeof parsed.method !== "string" || parsed.method.length === 0) {
    sendJson(res, 400, jsonRpcError(null, -32600, "Invalid Request"));
    return;
  }

  if (parsed.jsonrpc !== undefined && parsed.jsonrpc !== "2.0") {
    sendJson(res, 400, jsonRpcError(null, -32600, "Invalid jsonrpc version"));
    return;
  }

  const hasId = Object.hasOwn(parsed, "id") && parsed.id !== undefined;
  if (hasId && !isJsonRpcId(parsed.id)) {
    sendJson(res, 400, jsonRpcError(null, -32600, "Invalid request id"));
    return;
  }

  if (parsed.method === "notifications/initialized" || !hasId) {
    res.writeHead(202);
    res.end();
    return;
  }

  const id = parsed.id as JsonRpcId;
  const params = parsed.params;

  switch (parsed.method) {
    case "initialize": {
      const protocolVersion =
        isRecord(params) && typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION;
      sendJson(
        res,
        200,
        jsonRpcResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: TEAM_TOOLS_INSTRUCTIONS,
        }),
      );
      return;
    }
    case "server/discover":
    case "tools/list": {
      sendJson(res, 200, jsonRpcResult(id, { tools: teamBridge.listTools(token) }));
      return;
    }
    case "ping": {
      sendJson(res, 200, jsonRpcResult(id, {}));
      return;
    }
    case "tools/call": {
      await handleToolCall(res, id, token, params, teamBridge, logger);
      return;
    }
    default: {
      sendJson(res, 200, jsonRpcError(id, -32601, `Method not found: ${parsed.method}`));
      return;
    }
  }
}

async function handleToolCall(
  res: ServerResponse,
  id: JsonRpcId,
  token: string,
  params: unknown,
  teamBridge: TeamBridgePort,
  logger: Logger,
): Promise<void> {
  if (!isRecord(params) || typeof params.name !== "string" || params.name.length === 0) {
    sendJson(res, 200, jsonRpcError(id, -32602, "Invalid params: tool name is required"));
    return;
  }

  try {
    const outcome = await teamBridge.handleToolCall(token, params.name, params.arguments ?? {});
    sendJson(
      res,
      200,
      jsonRpcResult(id, {
        content: outcome.content,
        isError: outcome.isError ?? false,
      }),
    );
  } catch (error) {
    if (error instanceof AppError) {
      sendJson(
        res,
        200,
        jsonRpcResult(id, {
          content: [{ type: "text", text: error.message }],
          isError: true,
        }),
      );
      return;
    }
    logger.error("Team MCP tool call failed", { tool: params.name, error });
    sendJson(
      res,
      200,
      jsonRpcResult(id, {
        content: [{ type: "text", text: "Internal tool error" }],
        isError: true,
      }),
    );
  }
}

function isWellKnownOauthPath(pathname: string): boolean {
  return pathname === WELL_KNOWN_PREFIX || pathname.startsWith(`${WELL_KNOWN_PREFIX}/`);
}

function extractAgentToken(pathname: string): string | null {
  if (!pathname.startsWith(MCP_TEAM_PREFIX)) return null;
  const rawToken = pathname.slice(MCP_TEAM_PREFIX.length);
  if (rawToken.length === 0 || rawToken.includes("/")) return null;
  try {
    const decoded = decodeURIComponent(rawToken);
    return decoded.length > 0 && !decoded.includes("/") ? decoded : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

function jsonRpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
