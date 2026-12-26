import type { TuiConfig } from "@/config.js";
import {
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
  }) => Promise<StartedServer>;
  readonly findServerEntryFn?: (options: { readonly env: NodeJS.ProcessEnv }) => string | null;
  readonly probeServer?: (url: string) => Promise<boolean>;
  readonly cwd?: string;
}

/** The server the terminal talks to. */
export interface LocalServer {
  readonly config: TuiConfig;
  /** The server this process started and has to stop, or null. */
  readonly started: StartedServer | null;
  /** Why there is no server, or null. */
  readonly message: string | null;
}

/** An orderly stop is usually done before this, and then nothing needs saying. */
const STOP_NOTICE_MS = 400;

async function defaultProbe(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/api/health`, {
      signal: AbortSignal.timeout(600),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Picks the server the workbench talks to: one that is already answering on the configured URL,
 * or a fresh child process on an ephemeral port. Starting one is a convenience of running `uriel`
 * from a checkout; `--no-start`, an explicit `--url` or `APP_URIEL_URL` skip it entirely.
 */
export async function resolveLocalServer(
  config: TuiConfig,
  deps: LocalServerDeps,
): Promise<LocalServer> {
  const probe = deps.probeServer ?? defaultProbe;
  if (await probe(config.serverUrl)) return { config, started: null, message: null };

  const findEntry = deps.findServerEntryFn ?? findServerEntry;
  const entry = findEntry({ env: config.env });
  if (entry === null) return { config, started: null, message: missingServerMessage(config) };

  try {
    const started = await (deps.startServerFn ?? startServer)({ entry, env: config.env });
    return {
      config: { ...config, serverUrl: started.serverUrl, sessionToken: started.sessionToken },
      started,
      message: null,
    };
  } catch (error) {
    return {
      config,
      started: null,
      message: `Could not start the Uriel server: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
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
