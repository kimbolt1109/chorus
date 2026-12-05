import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

import { PROTOCOL_VERSION } from "@chorus/core";

import { loadConfig } from "./config.js";

export function createApp(): Server {
  return createServer(handleRequest);
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
    return;
  }
  sendJson(res, 404, { error: "not found" });
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const server = createApp();
  server.listen(config.port, () => {
    console.log(`@chorus/server listening on port ${config.port}`);
  });
}
