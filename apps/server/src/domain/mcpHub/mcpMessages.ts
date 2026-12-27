export type McpId = string | number;

export interface McpError {
  code: number;
  message: string;
  data?: unknown;
}

export interface McpRequest {
  jsonrpc: "2.0";
  id: McpId;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export interface McpResponse {
  jsonrpc: "2.0";
  id: McpId;
  result?: unknown;
  error?: McpError;
}

export type McpMessage = McpRequest | McpNotification | McpResponse;

export const METHOD_NOT_FOUND = -32601;
/** In the range JSON-RPC leaves to servers: the MCP server could not be started, or it stopped. */
export const SERVER_UNAVAILABLE = -32000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One JSON-RPC message, or null for anything else (a batch among them, which MCP has dropped). */
export function readMcpMessage(value: unknown): McpMessage | null {
  if (!isRecord(value) || value.jsonrpc !== "2.0") return null;
  const { id, method, params } = value;
  const hasId = typeof id === "string" || typeof id === "number";
  if (typeof method === "string" && method !== "") {
    if (params !== undefined && !isRecord(params)) return null;
    const call = { jsonrpc: "2.0" as const, method, ...(params === undefined ? {} : { params }) };
    if (hasId) return { ...call, id };
    return id === undefined ? call : null;
  }
  if (!hasId || (value.result === undefined && !isRecord(value.error))) return null;
  return value as unknown as McpResponse;
}

export function isRequest(message: McpMessage): message is McpRequest {
  return "method" in message && "id" in message;
}

export function isResponse(message: McpMessage): message is McpResponse {
  return !("method" in message);
}

export function resultMessage(id: McpId, result: unknown): McpResponse {
  return { jsonrpc: "2.0", id, result };
}

export function errorMessage(id: McpId, code: number, message: string): McpResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function notification(method: string, params?: Record<string, unknown>): McpNotification {
  return { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) };
}
