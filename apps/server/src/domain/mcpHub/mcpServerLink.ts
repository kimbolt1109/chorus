import { pathToFileURL } from "node:url";

import { AppError, ConflictError } from "@chorus/core";

import type { Logger } from "@/lib/logger.js";

import type { McpLaunch, McpStream, StartMcpChild } from "./mcpHubPorts.js";
import {
  errorMessage,
  isRecord,
  isRequest,
  isResponse,
  METHOD_NOT_FOUND,
  notification,
  resultMessage,
  SERVER_UNAVAILABLE,
  type McpId,
  type McpMessage,
  type McpNotification,
  type McpRequest,
  type McpResponse,
} from "./mcpMessages.js";
import { MCP_LISTS, type McpServerCopy } from "./mcpServerCopy.js";
import { McpServerRun } from "./mcpServerRun.js";
import { changedLists, readServerCopy } from "./readServerCopy.js";

const START_LIMIT_MS = 60_000;
const LIST_LIMIT_MS = 30_000;
/**
 * Claude Code gives up on a remote tool after 5 silent minutes and on a local one after 30. Signs of
 * life in the first 25 give a server behind Uriel the same 30.
 */
const SIGN_OF_LIFE_MS = 60_000;
const SIGNS_OF_LIFE = 25;

const CLIENT_PARAMS: Record<string, unknown> = {
  protocolVersion: "2025-11-25",
  capabilities: { roots: { listChanged: true }, elicitation: { form: {}, url: {} } },
  clientInfo: { name: "claude-code", title: "Claude Code", version: "2" },
};

/** A session that uses the server. */
export interface McpLinkClient {
  /** A message that belongs to none of the client's requests. */
  notify(message: McpNotification): void;
}

export interface McpServerLinkOptions {
  name: string;
  launch(): Promise<McpLaunch>;
  start: StartMcpChild;
  /** The session's folder, told to a server that asks for it; null for a shared server. */
  folder: string | null;
  copy: McpServerCopy | null;
  /** Whether a silent call is kept from running into the client's limit for remote servers. */
  keepCallsAlive: boolean;
  /** Called after each start with what the server now says about itself. */
  onCopy(copy: McpServerCopy): void;
  /** The server asked its client something, which only the CLI itself can answer in full. */
  onAsked(method: string): void;
  logger: Logger;
  signOfLifeMs?: number;
}

interface Call {
  client: McpLinkClient;
  request: McpRequest;
  stream: McpStream;
  progressToken: McpId | undefined;
  /** Uriel's id for it and who got it, once it was sent. */
  sent: { id: number; run: McpServerRun } | null;
  progress: number;
  signs: NodeJS.Timeout | undefined;
}

/**
 * One stdio MCP server and the sessions that use it. The process starts at the first call and again
 * at the first call after it died. Calls of several sessions run side by side under Uriel's own ids.
 */
export class McpServerLink {
  copy: McpServerCopy | null;
  /** What the client said when it connected; a server may act on it. */
  clientParams = CLIENT_PARAMS;

  private readonly clients = new Set<McpLinkClient>();
  private readonly calls = new Set<Call>();
  private readonly sent = new Map<number, Call>();
  private nextId = 1;
  private run: Promise<McpServerRun> | null = null;
  private latest: McpServerRun | null = null;
  private listing: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: McpServerLinkOptions) {
    this.copy = options.copy;
  }

  get folder(): string | null {
    return this.options.folder;
  }

  attach(client: McpLinkClient): void {
    this.clients.add(client);
  }

  detach(client: McpLinkClient): void {
    this.clients.delete(client);
    for (const call of [...this.calls]) if (call.client === client) this.abandon(call);
  }

  /** Sends a request to the server; everything that answers it goes to `stream`. */
  relay(client: McpLinkClient, request: McpRequest, stream: McpStream): void {
    const meta = request.params?._meta;
    const token = isRecord(meta) ? meta.progressToken : undefined;
    const progressToken =
      typeof token === "string" || typeof token === "number" ? token : undefined;
    const call: Call = {
      client,
      request,
      stream,
      progressToken,
      sent: null,
      progress: 0,
      signs: undefined,
    };
    this.calls.add(call);
    this.showSignsOfLife(call);
    void this.sendCall(call);
  }

  /** The client no longer waits for the answer, so the server may stop working on it. */
  cancel(client: McpLinkClient, id: McpId): void {
    for (const call of this.calls) {
      if (call.client !== client || call.request.id !== id) continue;
      this.abandon(call);
      return;
    }
  }

  /** Passes on a notification; a server that does not run has nothing to be told. */
  async forward(message: McpNotification): Promise<void> {
    const run = await this.run?.catch(() => null);
    run?.write(message);
  }

  /** Takes what another start of the same server showed. One that runs here knows better. */
  adopt(copy: McpServerCopy): void {
    if (this.run === null) this.replaceCopy(copy);
  }

  /** Starts the server and reads what it says about itself. */
  async readCopy(): Promise<McpServerCopy> {
    await this.running();
    await this.listing;
    if (this.copy === null) throw this.unavailable("did not list its tools");
    return this.copy;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const call of [...this.calls]) this.fail(call, "was stopped");
    if (this.latest === null) return;
    this.latest.failQuestions("was stopped");
    await this.latest.stop();
  }

  private async sendCall(call: Call): Promise<void> {
    let run: McpServerRun;
    try {
      run = await this.running();
    } catch (error) {
      const message = error instanceof AppError ? error.message : this.text("could not be started");
      this.finish(call, errorMessage(call.request.id, SERVER_UNAVAILABLE, message));
      return;
    }
    if (!this.calls.has(call)) return;
    if (run.ended) {
      this.fail(call, "stopped");
      return;
    }
    const id = this.nextId++;
    call.sent = { id, run };
    this.sent.set(id, call);
    if (!run.write({ ...call.request, id, params: withToken(call, id) })) {
      this.fail(call, "stopped");
    }
  }

  private running(): Promise<McpServerRun> {
    if (this.stopped) return Promise.reject(this.unavailable("was stopped"));
    if (this.run === null) {
      const run = this.startUp();
      this.run = run;
      run.catch(() => {
        if (this.run === run) this.run = null;
      });
    }
    return this.run;
  }

  private async startUp(): Promise<McpServerRun> {
    const launch = await this.options.launch();
    if (this.stopped) throw this.unavailable("was stopped");
    const run = new McpServerRun(this.options.start(launch), (what) => this.unavailable(what));
    this.latest = run;
    void this.read(run);
    try {
      const init = await run.ask(this.nextId++, "initialize", this.clientParams, START_LIMIT_MS);
      if (!isRecord(init)) throw this.unavailable("gave no answer when it started");
      run.write(notification("notifications/initialized"));
      this.refresh(run, init, true);
      return run;
    } catch (error) {
      await this.end(run);
      throw error;
    }
  }

  private async read(run: McpServerRun): Promise<void> {
    try {
      for await (const message of run.messages) this.receive(run, message);
    } catch (error) {
      this.options.logger.debug("reading an MCP server failed", {
        server: this.options.name,
        error,
      });
    }
    run.ended = true;
    if (this.latest === run) this.run = null;
    for (const call of [...this.calls]) if (call.sent?.run === run) this.fail(call, "stopped");
    run.failQuestions("stopped");
    await this.end(run);
  }

  private async end(run: McpServerRun): Promise<void> {
    try {
      await run.stop();
    } catch (error) {
      this.options.logger.debug("an MCP server did not end well", {
        server: this.options.name,
        error,
      });
    }
  }

  private receive(run: McpServerRun, message: McpMessage): void {
    if (isResponse(message)) this.receiveAnswer(run, message);
    else if (isRequest(message)) run.write(this.answerServer(message));
    else this.receiveNotification(run, message);
  }

  private receiveAnswer(run: McpServerRun, message: McpResponse): void {
    if (run.takeAnswer(message) || typeof message.id !== "number") return;
    const call = this.sent.get(message.id);
    if (call !== undefined) this.finish(call, { ...message, id: call.request.id });
  }

  private answerServer(request: McpRequest): McpResponse {
    if (request.method === "ping") return resultMessage(request.id, {});
    this.options.onAsked(request.method);
    const { folder } = this.options;
    if (request.method === "roots/list" && folder !== null) {
      return resultMessage(request.id, { roots: [{ uri: pathToFileURL(folder).href }] });
    }
    // What Claude Code answers when nobody is there to ask.
    if (request.method === "elicitation/create") {
      return resultMessage(request.id, { action: "cancel" });
    }
    return errorMessage(request.id, METHOD_NOT_FOUND, "Method not found");
  }

  private receiveNotification(run: McpServerRun, message: McpNotification): void {
    if (message.method === "notifications/progress") {
      this.passProgress(message);
      return;
    }
    // About a request the server made itself, and Uriel answers those at once.
    if (message.method === "notifications/cancelled") return;
    const init = this.copy?.init;
    if (init !== undefined && Object.values(MCP_LISTS).some((l) => l.changed === message.method)) {
      this.refresh(run, init, false);
      return;
    }
    for (const client of this.clients) client.notify(message);
  }

  private passProgress(message: McpNotification): void {
    const token = message.params?.progressToken;
    const call = typeof token === "number" ? this.sent.get(token) : undefined;
    if (call?.progressToken === undefined) return;
    const { progress } = message.params ?? {};
    if (typeof progress === "number") call.progress = progress;
    call.stream.send({
      ...message,
      params: { ...message.params, progressToken: call.progressToken },
    });
    this.showSignsOfLife(call);
  }

  /** Repeats the last progress of a call that is silent. */
  private showSignsOfLife(call: Call): void {
    clearInterval(call.signs);
    const { progressToken } = call;
    if (progressToken === undefined || !this.options.keepCallsAlive) return;
    let left = SIGNS_OF_LIFE;
    call.signs = setInterval(() => {
      left -= 1;
      if (left === 0) clearInterval(call.signs);
      call.stream.send(
        notification("notifications/progress", { progressToken, progress: call.progress }),
      );
    }, this.options.signOfLifeMs ?? SIGN_OF_LIFE_MS);
    call.signs.unref();
  }

  /** One reading at a time, so that an older list never replaces a newer one. */
  private refresh(run: McpServerRun, init: Record<string, unknown>, afterStart: boolean): void {
    this.listing = this.listing.then(async () => {
      if (run.ended) return;
      const copy = await readServerCopy({
        init,
        folder: this.options.folder,
        before: this.copy,
        ask: (method, params) => run.ask(this.nextId++, method, params, LIST_LIMIT_MS),
      });
      if (copy === null) return;
      this.replaceCopy(copy);
      if (afterStart) this.options.onCopy(copy);
    });
  }

  private replaceCopy(copy: McpServerCopy): void {
    const before = this.copy;
    this.copy = copy;
    for (const method of before === null ? [] : changedLists(before, copy)) {
      for (const client of this.clients) client.notify(notification(method));
    }
  }

  private abandon(call: Call): void {
    const { sent } = call;
    this.settle(call);
    if (sent === null) return;
    sent.run.write(notification("notifications/cancelled", { requestId: sent.id }));
  }

  private fail(call: Call, what: string): void {
    this.finish(call, errorMessage(call.request.id, SERVER_UNAVAILABLE, this.text(what)));
  }

  private finish(call: Call, answer: McpResponse): void {
    if (!this.calls.has(call)) return;
    this.settle(call, answer);
  }

  private settle(call: Call, answer?: McpResponse): void {
    clearInterval(call.signs);
    this.calls.delete(call);
    if (call.sent !== null) this.sent.delete(call.sent.id);
    if (answer !== undefined) call.stream.send(answer);
    call.stream.end();
  }

  private unavailable(what: string): ConflictError {
    return new ConflictError(this.text(what));
  }

  private text(what: string): string {
    return `The MCP server "${this.options.name}" ${what}.`;
  }
}

/** Two sessions may use the same progress token, so the server gets Uriel's id as the token. */
function withToken(call: Call, id: number): Record<string, unknown> | undefined {
  const { params } = call.request;
  if (call.progressToken === undefined || !isRecord(params?._meta)) return params;
  return { ...params, _meta: { ...params._meta, progressToken: id } };
}
