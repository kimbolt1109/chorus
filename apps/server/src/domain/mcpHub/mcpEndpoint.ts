import type { McpEndpointPort, McpStream } from "./mcpHubPorts.js";
import {
  errorMessage,
  isRequest,
  isResponse,
  METHOD_NOT_FOUND,
  type McpMessage,
  type McpNotification,
} from "./mcpMessages.js";
import { answerFromCopy } from "./mcpServerCopy.js";
import type { McpLinkClient, McpServerLink } from "./mcpServerLink.js";

/** One MCP server as one session sees it: known answers at once, the rest from the server. */
export class McpEndpoint implements McpEndpointPort, McpLinkClient {
  private listeners = new Set<McpStream>();

  constructor(private readonly link: McpServerLink) {
    link.attach(this);
  }

  handle(message: McpMessage, openStream: (gone: () => void) => McpStream): McpMessage | null {
    // Uriel answers what a server asks, so no answer is ever awaited from the client.
    if (isResponse(message)) return null;
    if (!isRequest(message)) {
      this.handleNotification(message);
      return null;
    }
    if (message.method === "initialize" && message.params !== undefined) {
      this.link.clientParams = message.params;
    }
    const { copy } = this.link;
    const known = copy === null ? null : answerFromCopy(message, copy, this.link.folder);
    if (known !== null) return known;
    // Claude Code asks this before it connects, and falls back to `initialize`.
    if (message.method === "server/discover") {
      return errorMessage(message.id, METHOD_NOT_FOUND, "Method not found");
    }
    const stream = openStream(() => this.link.cancel(this, message.id));
    this.link.relay(this, message, stream);
    return null;
  }

  listen(stream: McpStream): () => void {
    this.listeners.add(stream);
    return () => {
      this.listeners.delete(stream);
    };
  }

  notify(message: McpNotification): void {
    for (const stream of this.listeners) stream.send(message);
  }

  close(): void {
    this.link.detach(this);
    for (const stream of this.listeners) stream.end();
    this.listeners.clear();
  }

  private handleNotification(message: McpNotification): void {
    if (message.method === "notifications/cancelled") {
      const id = message.params?.requestId;
      if (typeof id === "string" || typeof id === "number") this.link.cancel(this, id);
      return;
    }
    // The server has been told so by Uriel, when it started.
    if (message.method === "notifications/initialized") return;
    void this.link.forward(message);
  }
}
