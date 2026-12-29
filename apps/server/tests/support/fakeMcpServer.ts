import type {
  McpChild,
  McpLaunch,
  McpServerRecord,
  McpServerRecords,
  McpStream,
  OwnedMcpServer,
} from "@/domain/mcpHub/mcpHubPorts.js";
import {
  isRequest,
  resultMessage,
  type McpMessage,
  type McpRequest,
} from "@/domain/mcpHub/mcpMessages.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

/** One started process of a fake MCP server, driven by the test. */
export class FakeMcpProcess implements McpChild {
  readonly received: McpMessage[] = [];
  readonly messages = new AsyncQueue<McpMessage>();
  stops = 0;

  constructor(
    readonly launch: McpLaunch,
    private readonly server: FakeMcpServer,
  ) {}

  send(message: McpMessage): void {
    if (this.messages.ended) throw new Error("the process is gone");
    this.received.push(message);
    if (!isRequest(message)) return;
    if (message.method === "initialize") {
      if (this.server.isSilent) return;
      this.say(resultMessage(message.id, this.server.init));
    } else if (message.method.endsWith("/list")) {
      this.say(this.server.answerList(message));
    }
  }

  say(...messages: McpMessage[]): void {
    for (const message of messages) this.messages.push(message);
  }

  /** The calls it got, in order. */
  calls(): McpRequest[] {
    return this.received.filter(isRequest).filter(({ method }) => method === "tools/call");
  }

  told(method: string): McpMessage[] {
    return this.received.filter((message) => "method" in message && message.method === method);
  }

  crash(): void {
    this.messages.end();
  }

  stop(): Promise<void> {
    this.stops += 1;
    this.messages.end();
    return Promise.resolve();
  }
}

/** An MCP server that answers what it is asked at the start; the test answers the calls. */
export class FakeMcpServer {
  readonly started: FakeMcpProcess[] = [];
  init: Record<string, unknown> = {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "fake", version: "1" },
  };
  lists: Record<string, unknown[]> = { tools: [{ name: "echo" }] };
  isSilent = false;

  readonly start = (launch: McpLaunch): FakeMcpProcess => {
    const child = new FakeMcpProcess(launch, this);
    this.started.push(child);
    return child;
  };

  answerList(request: McpRequest): McpMessage {
    const field =
      request.method === "resources/templates/list"
        ? "resourceTemplates"
        : (request.method.split("/")[0] ?? "");
    const entries = this.lists[field];
    return entries === undefined
      ? { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } }
      : resultMessage(request.id, { [field]: entries });
  }
}

export class CollectedStream implements McpStream {
  readonly messages: McpMessage[] = [];
  ended = false;
  send(message: McpMessage): void {
    this.messages.push(message);
  }
  end(): void {
    this.ended = true;
  }
}

export class McpRecordsInMemory implements McpServerRecords {
  private readonly saved = new Map<string, McpServerRecord>();

  get all(): McpServerRecord[] {
    return [...this.saved.values()].reverse();
  }
  read(server: Pick<McpServerRecord, "id" | "hash">, place: string | null) {
    return Promise.resolve(this.saved.get(keyOf({ ...server, place })) ?? null);
  }
  save(record: McpServerRecord): Promise<void> {
    const key = keyOf(record);
    this.saved.delete(key);
    this.saved.set(key, record);
    return Promise.resolve();
  }
  list(): Promise<McpServerRecord[]> {
    return Promise.resolve(this.all);
  }
}

function keyOf({ id, hash, place }: Pick<McpServerRecord, "id" | "hash" | "place">): string {
  return JSON.stringify([id, hash, place]);
}

export function anOwnedServer(overrides: Partial<OwnedMcpServer> = {}): OwnedMcpServer {
  return {
    id: "user:notes",
    name: "notes",
    scope: "user",
    project: null,
    hash: "hash-1",
    place: "C:/a",
    valuesKey: "values-1",
    canShare: true,
    shareKey: "key-1",
    entryOptions: {},
    mayKeepCallsAlive: true,
    unsupported: null,
    launch: (target) =>
      Promise.resolve({ command: "notes", args: [], cwd: `folder of ${target}`, env: {} }),
    ...overrides,
  };
}

export function toolCall(id: number, text: string, progressToken?: number): McpRequest {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "echo",
      arguments: { text },
      ...(progressToken === undefined ? {} : { _meta: { progressToken } }),
    },
  };
}
