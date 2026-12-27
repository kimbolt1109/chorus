import { TERMINAL_JOIN_LABEL } from "@chorus/core";

import type { TuiConfig } from "@/config.js";

import { askServer, joinOpenUriel, type AskServer, type JoinedServer } from "./joinServer.js";
import {
  DataFolderInUse,
  findServerEntry,
  ownServerEntry,
  startServer,
  type StartedServer,
} from "./serverProcess.js";

export interface LocalServerDeps {
  /** Starts the built server; injected so tests never spawn a process. */
  readonly startServerFn?: (options: {
    readonly entry: string;
    readonly env: NodeJS.ProcessEnv;
    readonly onWaiting: () => void;
  }) => Promise<StartedServer>;
  readonly findServerEntryFn?: (options: { readonly env: NodeJS.ProcessEnv }) => string | null;
  readonly askServerFn?: AskServer;
}

/** The server the terminal talks to. */
export interface LocalServer {
  readonly config: TuiConfig;
  /** The server this process started and has to stop, or null. */
  readonly started: StartedServer | null;
  /** The server of an open Uriel that this process uses, or null. */
  readonly joined: JoinedServer | null;
  /** Why there is no server, or null. */
  readonly message: string | null;
}

/** An orderly stop is usually done before this, and then nothing needs saying. */
const STOP_NOTICE_MS = 400;

const WAITING =
  "Uriel's data folder is in use. Waiting a few seconds in case the other Uriel is closing…\n";
const ALREADY_OPEN = `Uriel is already open. Close it, or switch on "${TERMINAL_JOIN_LABEL}" in its settings, and try again.`;
/** Added when the server may be one up to 0.2.11: such a server holds no lock and lets nobody join. */
const MAYBE_OLDER = " An older Uriel does not have this setting and has to be closed.";
const DOES_NOT_ANSWER =
  "Uriel is already open, but it does not answer. Try again in a moment, or close it first.";

/**
 * Picks the server the workbench talks to: one that takes our token on the configured URL, the one of
 * an open Uriel that lets terminals join, or a fresh child process on an ephemeral port. Only one
 * server may use a data folder. `--no-start`, an explicit `--url` or `APP_URIEL_URL` skip all of it.
 */
export async function resolveLocalServer(
  config: TuiConfig,
  deps: LocalServerDeps,
  stderr: Pick<NodeJS.WriteStream, "write">,
): Promise<LocalServer> {
  const none = { config, started: null, joined: null };
  const ask = deps.askServerFn ?? askServer;
  const answer = await ask(config.serverUrl, config.sessionToken);
  if (answer === "accepts") return { ...none, message: null };
  const open = await joinOpenUriel(config.env, ask);
  if (open !== null && open !== "silent") return useJoined(config, open);
  if (answer === "refuses") {
    const reason = open === "silent" ? DOES_NOT_ANSWER : ALREADY_OPEN + MAYBE_OLDER;
    return { ...none, message: `${reason}\n` };
  }

  const findEntry = deps.findServerEntryFn ?? findServerEntry;
  const entry = findEntry({ env: config.env });
  if (entry === null) return { ...none, message: missingServerMessage(config) };

  try {
    const started = await (deps.startServerFn ?? startServer)({
      entry,
      env: config.env,
      onWaiting: () => void stderr.write(WAITING),
    });
    return {
      config: { ...config, serverUrl: started.serverUrl, sessionToken: started.sessionToken },
      started,
      joined: null,
      message: null,
    };
  } catch (error) {
    if (!(error instanceof DataFolderInUse)) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ...none, message: `Could not start the Uriel server: ${reason}\n` };
    }
    if (!error.byUriel) return { ...none, message: `${error.message}\n` };
    // It may have been starting too, and have written its invitation only now.
    const late = await joinOpenUriel(config.env, ask);
    if (late !== null && late !== "silent") return useJoined(config, late);
    return { ...none, message: `${late === "silent" ? DOES_NOT_ANSWER : ALREADY_OPEN}\n` };
  }
}

function useJoined(config: TuiConfig, joined: JoinedServer): LocalServer {
  const { serverUrl, sessionToken } = joined;
  return { config: { ...config, serverUrl, sessionToken }, started: null, joined, message: null };
}

function missingServerMessage(config: TuiConfig): string {
  if (config.serverEntry !== null) {
    return `APP_SERVER_ENTRY names a file that does not exist: ${config.serverEntry}\n`;
  }
  return [
    "No Uriel server is running, and there is none to start beside this client.",
    `Looked for ${ownServerEntry()}`,
    "Run `pnpm run build` in the Uriel folder, or set APP_SERVER_ENTRY to a built server,",
    "or pass --url and --token for a server that runs elsewhere.",
    "",
  ].join("\n");
}

/** Waits until a server this process started is gone, and says so when that takes a moment. */
export async function stopLocalServer(
  started: StartedServer,
  stderr: Pick<NodeJS.WriteStream, "write">,
): Promise<void> {
  const notice = setTimeout(() => {
    stderr.write("Stopping Uriel and its agents… Ctrl+C stops them at once.\n");
  }, STOP_NOTICE_MS);
  try {
    if (!(await started.stop())) {
      stderr.write("The Uriel server did not stop. End its node.exe in Task Manager.\n");
    }
  } finally {
    clearTimeout(notice);
  }
}
