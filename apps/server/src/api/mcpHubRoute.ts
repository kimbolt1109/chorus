import type { IncomingMessage, ServerResponse } from "node:http";

import type { McpHubRoutePort, McpStream } from "@/domain/mcpHub/mcpHubPorts.js";
import { MCP_HUB_PREFIX } from "@/domain/mcpHub/mcpHub.js";
import { readMcpMessage, type McpMessage } from "@/domain/mcpHub/mcpMessages.js";

import { PayloadTooLargeError, readBody, sendJson } from "./httpCodec.js";
import { isLoopbackAddress } from "./teamMcpRoute.js";

/** A tool call may carry a whole file. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Some clients drop a connection that is silent for a few minutes. */
const HEARTBEAT_MS = 20_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;

/**
 * `/mcp/hub/<session token>/<server>`: the owner's MCP servers, for the sessions of a CLI on this
 * computer (ADR 041). The rules are those of the team bridge (ADR 009): anything but loopback gets
 * a 404 before the token or the body is looked at, and so does an address that is not in use.
 */
export async function handleMcpHubRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  hub: McpHubRoutePort | undefined,
): Promise<boolean> {
  if (!url.pathname.startsWith(MCP_HUB_PREFIX)) return false;
  const address = isLoopbackAddress(req.socket?.remoteAddress) ? readAddress(url.pathname) : null;
  const endpoint = address === null ? null : hub?.endpoint(address.token, address.server);
  if (endpoint === null || endpoint === undefined) {
    sendJson(res, 404, { error: "not_found" });
    return true;
  }

  if (req.method === "GET") {
    const stopListening = endpoint.listen(openEventStream(res, () => stopListening()));
    return true;
  }
  if (req.method === "DELETE") {
    res.writeHead(204).end();
    return true;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "GET, POST, DELETE" }).end();
    return true;
  }

  const message = await readMessage(req, res);
  if (message === null) return true;
  let streams = false;
  const answer = endpoint.handle(message, (gone) => {
    streams = true;
    return openEventStream(res, gone);
  });
  if (answer !== null) sendJson(res, 200, answer);
  else if (!streams) res.writeHead(202).end();
  return true;
}

function readAddress(pathname: string): { token: string; server: string } | null {
  const [token, server, ...rest] = pathname.slice(MCP_HUB_PREFIX.length).split("/");
  if (!token || !server || rest.length > 0) return null;
  try {
    return { token, server: decodeURIComponent(server) };
  } catch {
    return null;
  }
}

/** Sends the refusal itself and returns null when the body is not one MCP message. */
async function readMessage(req: IncomingMessage, res: ServerResponse): Promise<McpMessage | null> {
  let body: unknown;
  try {
    body = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString("utf8"));
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(res, 413, failure(INVALID_REQUEST, error.message), { connection: "close" });
    } else {
      sendJson(res, 400, failure(PARSE_ERROR, "Parse error"));
    }
    return null;
  }
  const message = readMcpMessage(body);
  if (message === null) sendJson(res, 400, failure(INVALID_REQUEST, "Invalid Request"));
  return message;
}

function failure(code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

/**
 * Answers with server-sent events. The headers go out at once, because Claude Code gives a server a
 * minute to begin an answer. `gone` is called when the client closes the connection first.
 */
function openEventStream(res: ServerResponse, gone: () => void): McpStream {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  res.flushHeaders();
  const heartbeat = setInterval(() => res.write(": \n\n"), HEARTBEAT_MS);
  heartbeat.unref();
  res.on("close", () => {
    clearInterval(heartbeat);
    if (!res.writableEnded) gone();
  });
  return {
    send(message) {
      if (res.writable) res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
    },
    end() {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    },
  };
}
