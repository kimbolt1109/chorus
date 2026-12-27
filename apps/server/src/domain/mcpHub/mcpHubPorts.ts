import type { McpServerMode, McpServerScope, McpServerView } from "@chorus/core";

import type { McpMessage } from "./mcpMessages.js";
import type { McpServerCopy } from "./mcpServerCopy.js";

/** A program to run, with the environment its owner gave it. Lives only while a child starts. */
export interface McpLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

/** `session`: as the CLI would start it for one session. `shared`: for all of them, in no project. */
export type McpLaunchTarget = "session" | "shared";

/** A stdio MCP server the owner set up for a CLI, as it stands when a session opens. */
export interface OwnedMcpServer {
  /** Stays the same while the owner changes the command: scope, project and name. */
  id: string;
  /** The name the CLI uses, which its tool names and the owner's saved approvals contain. */
  name: string;
  scope: McpServerScope;
  /** The project folder of a project or local server. */
  project: string | null;
  /** Of the command, the arguments and the names of the environment variables. */
  hash: string;
  /**
   * Where the session works, the same in every worktree of a repository. A server may offer other
   * tools elsewhere.
   */
  place: string;
  /** Changes with the values of its environment variables, so it is never saved. */
  valuesKey: string;
  canShare: boolean;
  /**
   * Equal for the sessions that may share one server: same owner's account, same values. Never
   * saved.
   */
  shareKey: string;
  /** Settings of the owner's entry that mean the same for a server reached over HTTP. */
  entryOptions: Readonly<Record<string, unknown>>;
  /** False when the owner set a time limit, which a sign of life from Uriel would defeat. */
  mayKeepCallsAlive: boolean;
  /** Why the CLI has to start it itself, or null. */
  unsupported: string | null;
  /**
   * Reads the owner's settings again and returns what to start. Throws an AppError when the server
   * is gone or no longer the one this session was opened with.
   */
  launch(target: McpLaunchTarget): Promise<McpLaunch>;
}

/** A running stdio MCP server. */
export interface McpChild {
  /** Throws when the process no longer takes input. */
  send(message: McpMessage): void;
  /** Ends when the process does. A result that is too long arrives as an error for its call. */
  readonly messages: AsyncIterable<McpMessage>;
  stop(): Promise<void>;
}

/** Throws an AppError when the program cannot be found. */
export type StartMcpChild = (launch: McpLaunch) => McpChild;

/** What Uriel remembers of a server between sessions. Holds no arguments and no environment. */
export interface McpServerRecord {
  id: string;
  name: string;
  scope: McpServerScope;
  project: string | null;
  canShare: boolean;
  hash: string;
  /**
   * Where sessions work that get this copy. Null for a shared server, and for what holds of the
   * server wherever it runs.
   */
  place: string | null;
  /** What it asked of its client, or sends by itself, that only the CLI can handle. */
  asks: string | null;
  /** Why it was not even started to read it. */
  unsupported: string | null;
  copy: McpServerCopy | null;
}

export interface McpServerRecords {
  read(
    server: Pick<McpServerRecord, "id" | "hash">,
    place: string | null,
  ): Promise<McpServerRecord | null>;
  /** Replaces what was kept for the same id, hash and place. */
  save(record: McpServerRecord): Promise<void>;
  /** Those used last come first. */
  list(): Promise<McpServerRecord[]>;
}

export interface McpHubSettings {
  enabled: boolean;
  modes: Readonly<Record<string, McpServerMode>>;
}

/** Where a client gets the messages that belong to one of its requests, or to none. */
export interface McpStream {
  send(message: McpMessage): void;
  end(): void;
}

/** One MCP server as one session sees it. */
export interface McpEndpointPort {
  /**
   * Returns what can be answered at once. Null means the message needs no answer, or that the
   * answer comes through the stream made by `openStream`. `gone` tells that nobody reads it any more.
   */
  handle(message: McpMessage, openStream: (gone: () => void) => McpStream): McpMessage | null;
  /** Takes the messages that belong to no request. Returns how to stop. */
  listen(stream: McpStream): () => void;
}

export interface McpHubRoutePort {
  endpoint(token: string, server: string): McpEndpointPort | null;
}

/** The entry that takes the place of the owner's in the MCP file of one session. */
export type McpHubEntry = { type: "http"; url: string } & Record<string, unknown>;

export interface McpHubSession {
  /** By server name. A server that is not here is the CLI's own to start. */
  readonly entries: Readonly<Record<string, McpHubEntry>>;
  /**
   * The CLI has connected its servers; `ids` are those it runs itself. Uriel gets to know them, and
   * looks again at what it knows of the others when that is old.
   */
  report(ids: readonly string[]): void;
  /** Revokes the session's address and ends what was started for it. */
  close(): Promise<void>;
}

export interface McpHubPort {
  /** Whether a session that opens now would get anything from the hub. */
  isOn(): boolean;
  /** Null when it is not on. */
  openSession(servers: readonly OwnedMcpServer[], folder: string): Promise<McpHubSession | null>;
  /** The CLI could not reach the servers through Uriel: from now on it starts them all itself. */
  giveUp(reason: string): void;
}

export interface McpServerListPort {
  list(): Promise<McpServerView[]>;
}
