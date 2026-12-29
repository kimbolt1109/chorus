import { realpathSync, statSync } from "node:fs";
import { platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import {
  ProviderError,
  type Failure,
  type OpenSessionOptions,
  type ProviderProfile,
} from "@chorus/core";
import { z } from "zod";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import {
  JsonRpcError,
  JsonRpcPeer,
  type JsonRpcPeerOptions,
} from "@/infrastructure/process/jsonRpcPeer.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { redactText } from "./codexFailure.js";
import { codexEnv, hasOnlyClaudeRules, readEnv } from "./codexFolders.js";
import { onlyOwnerGuardHooks } from "./codexGuardHooks.js";
import { modelSettings, permissionSettings } from "./codexOptions.js";

const STARTUP_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 120_000;
/** For a question to an app-server that serves no session. */
export const DISCOVERY_TIMEOUT_MS = 30_000;
const EXIT_STATUS_GRACE_MS = 250;
const SHUTDOWN_GRACE_MS = 1_500;
const STDERR_TAIL_BYTES = 8192;
const NON_NATIVE = /\.(?:cmd|bat|ps1|js|cjs|mjs|sh)$/i;
/** Plugins bring MCP servers of their own, which `config/read` does not name. */
const LEAN_FEATURES = [
  "hooks",
  "plugins",
  "apps",
  "computer_use",
  "browser_use",
  "in_app_browser",
] as const;
export type CodexFeature = (typeof LEAN_FEATURES)[number];

type Environment = AdapterDeps["env"];
type PeerHandlers = Pick<JsonRpcPeerOptions, "onRequest" | "onNotification">;
interface CodexProcessOptions {
  handlers?: PeerHandlers;
  /** Start without the owner's hooks, plugins, apps and MCP servers. */
  lean?: boolean;
  userMcpNames?: readonly string[];
  /** What stays on although the session is lean or was asked to run no hooks. */
  keepFeatures?: readonly CodexFeature[];
  requestTimeoutMs?: number;
}

export function resolveCodexBinary(profile: ProviderProfile, env: Environment): string | null {
  if (profile.binaryPath !== null) {
    const path = profile.binaryPath;
    if (
      !isAbsolute(path) ||
      NON_NATIVE.test(path) ||
      (platform() === "win32" && !/\.exe$/i.test(path))
    )
      return null;
    try {
      return statSync(path).isFile() ? nativePath(path) : null;
    } catch {
      return null;
    }
  }
  const localAppData = platform() === "win32" ? readEnv(env, "LOCALAPPDATA") : undefined;
  if (localAppData !== undefined) {
    const nativeInstall = findOnPath(["codex.exe"], {
      env: { PATH: join(localAppData, "Programs", "OpenAI", "Codex", "bin") },
    });
    if (nativeInstall !== null) return nativeInstall;
  }
  return nativePath(findOnPath(["codex"], { env }));
}

function nativePath(path: string | null): string | null {
  if (path === null || platform() === "win32") return path;
  try {
    const target = realpathSync(path);
    return NON_NATIVE.test(target) ? null : path;
  } catch {
    return null;
  }
}

export function canDisableMcpServer(name: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(name);
}

export function codexArgs(
  lean: boolean,
  userMcpNames: readonly string[] = [],
  keepFeatures: readonly CodexFeature[] = [],
): string[] {
  const args = ["app-server", "-c", "notify=[]"];
  if (!lean) return args;
  for (const feature of LEAN_FEATURES) {
    if (!keepFeatures.includes(feature)) args.push("--disable", feature);
  }
  for (const name of userMcpNames) {
    // Codex splits override paths on dots and does not interpret quoted keys.
    if (canDisableMcpServer(name)) args.push("-c", `mcp_servers.${name}.enabled=false`);
  }
  return args;
}

export async function readCodexVersion(binary: string, deps: AdapterDeps): Promise<string | null> {
  const child = deps.spawn({
    command: binary,
    args: ["--version"],
    cwd: dirname(binary),
    env: codexEnv(deps.env),
  });
  const stdout = (async () => {
    let version: string | null = null;
    for await (const line of child.lines)
      version ??= /^codex-cli\s+([\w.+-]+)\s*$/.exec(line)?.[1] ?? null;
    return version;
  })();
  try {
    const result = await beforeDeadline(Promise.all([stdout, child.exited]), STARTUP_TIMEOUT_MS);
    return result?.[1].code === 0 ? result[0] : null;
  } finally {
    await child.terminate(SHUTDOWN_GRACE_MS);
  }
}

const initializeResponse = z.object({
  userAgent: z.string(),
  platformFamily: z.string().optional(),
});
const threadResponse = z.object({
  thread: z.object({ id: z.string().min(1) }),
  model: z.string().optional(),
  instructionSources: z.array(z.string()).optional().catch(undefined),
});
/** Codex 0.180.0 obeys these for one thread, and passes over a name it does not know. */
const NO_MEMORY = { "memories.use_memories": false, "memories.generate_memories": false };
/** Not `--disable hooks`: a Codex without that feature would refuse to start. */
const NO_HOOKS = { "features.hooks": false };
const ruleFilesResponse = z.object({
  config: z.object({ project_doc_fallback_filenames: z.array(z.string()).nullish() }),
});

export class CodexProcess {
  readonly peer: JsonRpcPeer;
  readonly disconnected: Promise<Failure>;
  private readonly child: CliProcess;
  private closing?: Promise<void>;
  private retirementCause?: string;
  private readonly keepFeatures: readonly CodexFeature[];

  constructor(
    binary: string,
    cwd: string,
    profile: ProviderProfile,
    deps: AdapterDeps,
    {
      handlers,
      lean = profile.lean,
      userMcpNames,
      keepFeatures = [],
      requestTimeoutMs = REQUEST_TIMEOUT_MS,
    }: CodexProcessOptions = {},
  ) {
    this.keepFeatures = keepFeatures;
    this.child = deps.spawn({
      command: binary,
      args: codexArgs(lean, userMcpNames, keepFeatures),
      cwd,
      env: codexEnv(deps.env),
      stderrTailBytes: STDERR_TAIL_BYTES,
    });
    this.peer = new JsonRpcPeer({
      process: this.child,
      dialect: { jsonrpcField: false },
      requestTimeoutMs,
      onNotification: handlers?.onNotification ?? (() => undefined),
      onRequest:
        handlers?.onRequest ??
        (async () => {
          throw new JsonRpcError(
            -32601,
            "Uriel does not handle credentials or interactive requests during discovery",
          );
        }),
      onProtocolError: () => deps.logger.debug("Ignoring malformed Codex frame"),
    });
    this.peer.start();
    this.disconnected = this.peer.closed.then(async () => {
      const exit = await beforeDeadline(
        this.child.exited.catch(() => null),
        EXIT_STATUS_GRACE_MS,
      );
      return this.transportFailure(this.retirementCause ?? "Codex app-server disconnected", exit);
    });
  }

  async initialize(): Promise<{ version?: string; platformFamily?: string }> {
    const raw = await this.peer.request(
      "initialize",
      {
        clientInfo: { name: "chorus", title: "Chorus", version: "0.1.0" },
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: [
            "mcpServer/startupStatus/updated",
            "hook/started",
            "hook/completed",
          ],
        },
      },
      { timeoutMs: STARTUP_TIMEOUT_MS },
    );
    const response = initializeResponse.safeParse(raw);
    if (!response.success)
      throw new ProviderError(this.transportFailure("Malformed Codex initialize response"));
    this.peer.notify("initialized", undefined);
    return {
      version: /^[\w.-]+\/([\w.+-]+)(?:\s|$)/.exec(response.data.userAgent)?.[1],
      platformFamily: response.data.platformFamily,
    };
  }

  openThread(options: OpenSessionOptions, profileId: string, logger: AdapterDeps["logger"]) {
    return duringStartup(options.signal, async () => {
      const { version } = await this.initialize();
      const { cwd, resume } = options;
      const { approvalPolicy, approvalsReviewer, sandbox } = permissionSettings(
        options.mode,
        profileId,
      );
      const { model, effort } = modelSettings(options.model);
      const settings = {
        cwd,
        model,
        approvalPolicy,
        approvalsReviewer,
        sandbox,
        config: {
          model_reasoning_effort: effort,
          ...(options.disableMemory === true ? NO_MEMORY : {}),
          ...(options.disableHooks === true ? await this.hooksOff(cwd, logger) : {}),
          ...(await this.ruleFiles(cwd)),
        },
      };
      const raw =
        resume === undefined
          ? await this.peer.request("thread/start", { ...settings, serviceName: "chorus" })
          : await this.peer.request(resume.fork ? "thread/fork" : "thread/resume", {
              ...settings,
              threadId: resume.nativeSessionId,
              excludeTurns: true,
            });
      const response = threadResponse.safeParse(raw);
      if (!response.success)
        throw new ProviderError(this.transportFailure("Malformed Codex thread response"));
      const { instructionSources } = response.data;
      logger.info("Codex opened a thread", { cwd, instructionSources });
      return { version, model: response.data.model, threadId: response.data.thread.id };
    });
  }

  /** The owner's hooks that can stop a tool limit their exec rules, which cannot be left out. */
  private async hooksOff(
    cwd: string,
    logger: AdapterDeps["logger"],
  ): Promise<Record<string, unknown>> {
    if (!this.keepFeatures.includes("hooks")) return NO_HOOKS;
    const answer = await this.peer.request("hooks/list", { cwds: [cwd] }).catch(() => undefined);
    const settings = onlyOwnerGuardHooks(answer);
    if (settings === null) {
      logger.warn("Codex did not name its hooks, so this session also runs without the owner's", {
        cwd,
      });
    }
    return settings ?? NO_HOOKS;
  }

  /**
   * Codex reads AGENTS.md only, so a project with nothing but a CLAUDE.md would give it no rules.
   * The setting replaces the owner's own list, which is therefore kept in front.
   */
  private async ruleFiles(cwd: string): Promise<Record<string, string[]>> {
    if (!hasOnlyClaudeRules(cwd)) return {};
    const raw = await this.peer
      .request("config/read", { includeLayers: false, cwd })
      .catch(() => undefined);
    const own = ruleFilesResponse.safeParse(raw).data?.config;
    if (own === undefined) return {};
    const names = new Set([...(own.project_doc_fallback_filenames ?? []), "CLAUDE.md"]);
    return { project_doc_fallback_filenames: [...names] };
  }

  async runtimeRequest(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    try {
      return await this.peer.request(method, params, { timeoutMs });
    } catch (error) {
      if (
        !(error instanceof ProviderError) ||
        error.failure.class !== "transport_error" ||
        (this.closing !== undefined && this.retirementCause === undefined)
      )
        throw error;
      this.retirementCause ??= error.message;
      const failure = await this.close().then(
        () => this.disconnected,
        () => this.transportFailure(this.retirementCause ?? error.message),
      );
      throw new ProviderError(failure);
    }
  }

  transportFailure(message: string, exit?: CliExit | null): Failure {
    const status = exit?.signal ?? (exit?.code == null ? undefined : `exit ${exit.code}`);
    const stderr = this.child.stderrTail();
    // A bounded tail can start inside a credential value whose label was cut off.
    const firstBreak = stderr.indexOf("\n");
    let start = 0;
    if (Buffer.byteLength(stderr) >= STDERR_TAIL_BYTES - 3) {
      start = firstBreak === -1 ? stderr.length : firstBreak + 1;
    }
    const tail = redactText(stderr.slice(start)).trim().slice(-3600);
    const prefix = redactText(message) + (status === undefined ? "" : ` (${status})`);
    return {
      class: "transport_error",
      message: `${prefix}${tail === "" ? "" : `\n${tail}`}`.slice(0, 4096),
      retryable: true,
    };
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.child.closeStdin();
    await this.child.terminate(SHUTDOWN_GRACE_MS);
    await this.peer.closed;
  }
}

export function startupAborted(): ProviderError {
  return new ProviderError({
    class: "transport_error",
    message: "Codex startup aborted",
    retryable: true,
  });
}

export async function duringStartup<T>(
  signal: AbortSignal | undefined,
  launch: () => Promise<T>,
): Promise<T> {
  if (signal === undefined) return launch();
  if (signal.aborted) throw startupAborted();
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(startupAborted());
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([aborted, launch()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function beforeDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
