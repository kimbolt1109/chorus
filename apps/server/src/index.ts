import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

import { buildGreeting, InvalidNameError } from "@chorus/core";

import { loadConfig } from "./config.js";

export function createApp(): Server {
  return createServer(handleRequest);
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/greet") {
    handleGreet(url, res);
    return;
  }
  sendJson(res, 404, { error: "not found" });
}

function handleGreet(url: URL, res: ServerResponse): void {
  const name = url.searchParams.get("name") ?? "";
  try {
    sendJson(res, 200, { greeting: buildGreeting(name) });
  } catch (error) {
    if (error instanceof InvalidNameError) {
      sendJson(res, 400, { error: error.message });
    } else {
      sendJson(res, 500, { error: "internal server error" });
    }
  }
}

function sendJson(res: ServerResponse, status: number, body: Record<string, string>): void {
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
