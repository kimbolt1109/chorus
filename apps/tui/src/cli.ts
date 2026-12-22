import {
  CouncilFormatSchema,
  type CouncilFormat,
  type ProviderEntry,
  type ShellSnapshot,
} from "@chorus/core";

import { findServerEntry, startServer, type StartedServer } from "@/bootstrap/serverProcess.js";
import { formatCouncilOutput, formatStatusOutput, formatUsageGuide } from "@/cliFormat.js";
import {
  createUrielClient,
  type HealthStatus,
  type UrielClient,
  type UrielClientOptions,
} from "@/client/urielClient.js";
import { normalizeServerUrl, type TuiConfig } from "@/config.js";
import { attachTui, createTuiApp, type AttachTuiOptions, type AttachTuiResult } from "@/tuiApp.js";
import { createWorkbench } from "@/app/workbench.js";
import type { LaunchMode, WorkbenchLaunch } from "@/app/launch.js";

export { formatCouncilOutput, formatStatusOutput, formatUsageGuide };

export const ATTACH_TARGETS = ["opencode", "claude", "codex", "qwen", "hermes"] as const;
export type AttachTarget = (typeof ATTACH_TARGETS)[number];

export interface CliGlobalOptions {
  readonly serverUrlOverride?: string;
  readonly tokenOverride?: string;
  readonly noColor?: boolean;
  readonly noStart?: boolean;
  /** `--continue` / `-c`: reopen the most recent thread in this folder. */
  readonly continueSession?: boolean;
  /** `--resume` / `-r` with no id: show the thread picker for this folder. */
  readonly resumePicker?: boolean;
  /** `--resume <id>` / `-r <id>`: open that thread by id or unique prefix. */
  readonly resumeThreadId?: string;
}

export type ParsedCliCommand =
  | { readonly kind: "help" }
  | ({ readonly kind: "workbench" } & CliGlobalOptions)
  | ({ readonly kind: "dashboard" } & CliGlobalOptions)
  | ({ readonly kind: "status" } & CliGlobalOptions)
  | ({
      readonly kind: "council";
      readonly prompt: string;
      readonly format: CouncilFormat;
      readonly groupId?: string;
    } & CliGlobalOptions)
  | ({
      readonly kind: "attach";
      readonly target: AttachTarget;
      readonly args: readonly string[];
    } & CliGlobalOptions);

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export interface CliDeps {
  readonly createClient?: (options: UrielClientOptions) => UrielClient;
  readonly attachFn?: (
    command: string,
    args?: readonly string[],
    options?: AttachTuiOptions,
  ) => Promise<AttachTuiResult>;
  /** Runs the thread-first workbench. */
  readonly runWorkbench?: (
    config: TuiConfig,
    client: UrielClient,
    launch: WorkbenchLaunch,
  ) => Promise<void>;
  /** Runs the six-tab supervision dashboard. */
  readonly runDashboard?: (config: TuiConfig, client: UrielClient) => Promise<void>;
  /** Starts the built server; injected so tests never spawn a process. */
  readonly startServerFn?: (options: {
    readonly entry: string;
    readonly env: NodeJS.ProcessEnv;
  }) => Promise<StartedServer>;
  readonly findServerEntryFn?: (options: {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
  }) => string | null;
  readonly probeServer?: (url: string) => Promise<boolean>;
  readonly stdout?: Pick<NodeJS.WriteStream, "write">;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
  readonly statusTimeoutMs?: number;
  readonly cwd?: string;
}

function takeFlagValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    throw new CliUsageError(`Missing value for ${flag}`);
  }
  return value;
}

/** Parses CLI arguments for `uriel` commands cleanly without external dependencies. */
export function parseCliArgs(argv: readonly string[]): ParsedCliCommand {
  const positionals: string[] = [];
  let serverUrlOverride: string | undefined;
  let tokenOverride: string | undefined;
  let noColor: boolean | undefined;
  let noStart: boolean | undefined;
  let continueSession: boolean | undefined;
  let resumePicker: boolean | undefined;
  let resumeThreadId: string | undefined;
  let formatRaw: string | undefined;
  let groupId: string | undefined;
  let attachPassthrough: string[] | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (attachPassthrough !== null) {
      attachPassthrough.push(arg);
      continue;
    }
    if (arg === "--" && positionals[0] === "attach") {
      attachPassthrough = [];
      continue;
    }
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    if (arg === "--no-color") {
      noColor = true;
      continue;
    }
    if (arg === "--no-start") {
      noStart = true;
      continue;
    }
    if (arg === "--continue" || arg === "-c") {
      continueSession = true;
      continue;
    }
    if (arg === "--resume" || arg === "-r") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        resumeThreadId = next;
        i += 1;
      } else {
        resumePicker = true;
      }
      continue;
    }
    if (arg === "--url") {
      serverUrlOverride = normalizeServerUrl(takeFlagValue(argv, i, "--url"));
      i += 1;
      continue;
    }
    if (arg === "--token") {
      tokenOverride = takeFlagValue(argv, i, "--token");
      i += 1;
      continue;
    }
    if (arg === "--format") {
      formatRaw = takeFlagValue(argv, i, "--format");
      i += 1;
      continue;
    }
    if (arg === "--group") {
      groupId = takeFlagValue(argv, i, "--group");
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && positionals[0] !== "attach") {
      throw new CliUsageError(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }

  const globals: CliGlobalOptions = {
    ...(serverUrlOverride !== undefined ? { serverUrlOverride } : {}),
    ...(tokenOverride !== undefined ? { tokenOverride } : {}),
    ...(noColor !== undefined ? { noColor } : {}),
    ...(noStart !== undefined ? { noStart } : {}),
    ...(continueSession !== undefined ? { continueSession } : {}),
    ...(resumePicker !== undefined ? { resumePicker } : {}),
    ...(resumeThreadId !== undefined ? { resumeThreadId } : {}),
  };

  if (continueSession === true && (resumePicker === true || resumeThreadId !== undefined)) {
    throw new CliUsageError("Choose one of --continue or --resume, not both.");
  }

  const command = positionals[0] ?? "workbench";
  const rest = positionals.slice(1);

  if (command === "workbench" || command === "tui") {
    if (rest.length > 0)
      throw new CliUsageError(`Unexpected argument for workbench: ${rest.join(" ")}`);
    return { kind: "workbench", ...globals };
  }

  if (command === "dashboard") {
    if (rest.length > 0) {
      throw new CliUsageError(`Unexpected argument for dashboard: ${rest.join(" ")}`);
    }
    return { kind: "dashboard", ...globals };
  }

  if (command === "status") {
    if (rest.length > 0) {
      throw new CliUsageError(`Unexpected argument for status: ${rest.join(" ")}`);
    }
    return { kind: "status", ...globals };
  }

  if (command === "fugu" || command === "council") {
    const defaultFormat: CouncilFormat = command === "fugu" ? "fugu" : "council";
    const parsedFormat = CouncilFormatSchema.safeParse(formatRaw ?? defaultFormat);
    if (!parsedFormat.success) {
      throw new CliUsageError(
        `Invalid --format "${formatRaw}"; expected quick_poll | council | debate | fugu`,
      );
    }
    const prompt = rest.join(" ").trim();
    if (prompt === "") throw new CliUsageError(`Usage: uriel ${command} "<prompt>"`);
    return {
      kind: "council",
      prompt,
      format: parsedFormat.data,
      ...(groupId !== undefined ? { groupId } : {}),
      ...globals,
    };
  }

  if (command === "attach") {
    const target = rest[0];
    if (target === undefined || !ATTACH_TARGETS.includes(target as AttachTarget)) {
      throw new CliUsageError(`Usage: uriel attach <${ATTACH_TARGETS.join("|")}>`);
    }
    return {
      kind: "attach",
      target: target as AttachTarget,
      args: [...rest.slice(1), ...(attachPassthrough ?? [])],
      ...globals,
    };
  }

  throw new CliUsageError(`Unknown command "${command}". Run "uriel --help" for usage.`);
}

function modelIdForCouncil(format: CouncilFormat): string {
  switch (format) {
    case "quick_poll":
      return "uriel/quick-poll";
    case "council":
      return "uriel/council";
    case "debate":
      return "uriel/debate";
    case "fugu":
      return "uriel/fugu";
  }
}

async function fetchShellProviders(
  client: UrielClient,
  timeoutMs: number,
): Promise<readonly ProviderEntry[]> {
  try {
    await client.connect();
  } catch {
    return [];
  }
  return await new Promise<readonly ProviderEntry[]>((resolve) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const finish = (providers: readonly ProviderEntry[]): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      client.close();
      resolve(providers);
    };
    const timer = setTimeout(() => finish([]), timeoutMs);
    timer.unref?.();
    unsub = client.subscribe<ShellSnapshot>(
      { kind: "shell" },
      {
        onSnapshot: (snap) => finish(snap.providers ?? []),
        onEvent: () => {},
        onEnd: () => finish([]),
      },
    );
  });
}

/** Executes the parsed CLI command and returns a process exit code. */
export async function runCli(
  argv: readonly string[],
  baseConfig: TuiConfig,
  deps: CliDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const clientFactory = deps.createClient ?? createUrielClient;
  const attachFn = deps.attachFn ?? attachTui;

  let cmd: ParsedCliCommand;
  try {
    cmd = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`${message}\n\n${formatUsageGuide()}\n`);
    return 2;
  }

  if (cmd.kind === "help") {
    stdout.write(`${formatUsageGuide()}\n`);
    return 0;
  }

  let effectiveConfig: TuiConfig = {
    serverUrl: cmd.serverUrlOverride ?? baseConfig.serverUrl,
    sessionToken: cmd.tokenOverride ?? baseConfig.sessionToken,
    noColor: cmd.noColor ?? baseConfig.noColor,
    env: baseConfig.env,
    explicitUrl: baseConfig.explicitUrl || cmd.serverUrlOverride !== undefined,
    autoStart: baseConfig.autoStart && cmd.noStart !== true,
    serverEntry: baseConfig.serverEntry,
  };

  /** What the workbench should open once it connects: a new thread here, the latest, or a picker. */
  const launch: WorkbenchLaunch = {
    cwd: deps.cwd ?? process.cwd(),
    ...(cmd.continueSession === true
      ? { mode: "continue" as LaunchMode }
      : cmd.resumeThreadId !== undefined
        ? { mode: "resume" as LaunchMode, threadId: cmd.resumeThreadId }
        : cmd.resumePicker === true
          ? { mode: "resume" as LaunchMode }
          : {}),
  };

  if (cmd.kind === "attach") {
    try {
      const result = await attachFn(cmd.target, cmd.args, { env: effectiveConfig.env });
      return result.exitCode ?? 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      stderr.write(`Failed to attach ${cmd.target}: ${msg}\n`);
      return 1;
    }
  }

  let stopServer: (() => void) | null = null;
  const interactive = cmd.kind === "workbench" || cmd.kind === "dashboard";
  const injectedRunner = deps.runWorkbench !== undefined || deps.runDashboard !== undefined;
  if (interactive && effectiveConfig.autoStart && !effectiveConfig.explicitUrl && !injectedRunner) {
    const local = await resolveLocalServer(effectiveConfig, deps);
    effectiveConfig = local.config;
    stopServer = local.stop;
    if (local.message !== null) stderr.write(local.message);
  }

  const client = clientFactory({
    serverUrl: effectiveConfig.serverUrl,
    sessionToken: effectiveConfig.sessionToken,
    autoReconnect: interactive,
  });

  if (cmd.kind === "status") {
    let health: HealthStatus | null = null;
    let healthError: string | undefined;
    try {
      health = await client.health();
    } catch (error) {
      healthError = error instanceof Error ? error.message : String(error);
    }
    const [providers, models] = await Promise.all([
      health !== null
        ? fetchShellProviders(client, deps.statusTimeoutMs ?? 1_500)
        : Promise.resolve([]),
      health !== null ? client.listOpenAiModels().catch(() => []) : Promise.resolve([]),
    ]);
    stdout.write(
      `${formatStatusOutput({
        serverUrl: effectiveConfig.serverUrl,
        health,
        healthError,
        providers,
        models,
        noColor: effectiveConfig.noColor,
      })}\n`,
    );
    return health !== null && health.ok ? 0 : 1;
  }

  if (cmd.kind === "council") {
    try {
      const response = await client.runFuguCompletion({
        model: modelIdForCouncil(cmd.format),
        messages: [{ role: "user", content: cmd.prompt }],
        stream: false,
        ...(cmd.groupId !== undefined ? { uriel_group_id: cmd.groupId } : {}),
      });
      stdout.write(`${formatCouncilOutput(response, cmd.format, effectiveConfig.noColor)}\n`);
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      stderr.write(`Council request failed: ${msg}\n`);
      return 1;
    }
  }

  try {
    if (cmd.kind === "dashboard") {
      if (deps.runDashboard !== undefined) {
        await deps.runDashboard(effectiveConfig, client);
      } else {
        const app = createTuiApp({ config: effectiveConfig, client, attachFn });
        await app.run();
      }
      return 0;
    }

    if (deps.runWorkbench !== undefined) {
      await deps.runWorkbench(effectiveConfig, client, launch);
      return 0;
    }

    const workbench = createWorkbench({
      config: effectiveConfig,
      client,
      attachFn,
      cwd: launch.cwd,
      ...(launch.mode === undefined ? {} : { launchMode: launch.mode }),
      ...(launch.threadId === undefined ? {} : { launchThreadId: launch.threadId }),
    });
    await workbench.run();
    return 0;
  } finally {
    stopServer?.();
  }
}

interface LocalServer {
  readonly config: TuiConfig;
  readonly stop: (() => void) | null;
  readonly message: string | null;
}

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
async function resolveLocalServer(config: TuiConfig, deps: CliDeps): Promise<LocalServer> {
  const probe = deps.probeServer ?? defaultProbe;
  if (await probe(config.serverUrl)) return { config, stop: null, message: null };

  const findEntry =
    deps.findServerEntryFn ??
    ((options: { env: NodeJS.ProcessEnv; cwd: string }) => findServerEntry(options));
  const entry = findEntry({ env: config.env, cwd: deps.cwd ?? process.cwd() });
  if (entry === null) {
    return {
      config,
      stop: null,
      message:
        "No Uriel server was found. Run `pnpm run build` first, or pass --url/--token for a running server.\n",
    };
  }

  const start = deps.startServerFn ?? startServer;
  try {
    const started = await start({ entry, env: config.env });
    return {
      config: {
        ...config,
        serverUrl: started.serverUrl,
        sessionToken: started.sessionToken,
      },
      stop: started.stop,
      message: null,
    };
  } catch (error) {
    return {
      config,
      stop: null,
      message: `Could not start the Uriel server: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
}
