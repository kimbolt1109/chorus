import {
  ProviderError,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderProfile,
  type ProviderSession,
  type ProviderStatus,
} from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { ClaudeMcpHandover } from "@/infrastructure/providers/claudeMcp/claudeMcpHandover.js";
import { mergeEnv } from "@/infrastructure/providers/claudeMcp/claudeServerEnv.js";

import { ClaudeConnection, readInitialization } from "./claudeConnection.js";
import { claudeFailure } from "./claudeFailure.js";
import { readLaunchSettings } from "./claudeKeptSettings.js";
import {
  CLAUDE_CAPABILITIES,
  claudeEnv,
  isLeanSession,
  keepsProjectServers,
  keepsUserSettings,
  passiveArgs,
  prepareSessionArgs,
  resolveClaude,
  sessionEnv,
} from "./claudeLaunch.js";
import { ClaudeSession, type ClaudeSessionTimeouts } from "./claudeSession.js";
import { cliQuota } from "./claudeUsage.js";
import { parseWireLine } from "./claudeWire.js";

export function createClaudeAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  timeouts: ClaudeSessionTimeouts = {},
): ProviderAdapter {
  const env = claudeEnv(deps.env);
  const spawn = (command: string, args: string[]) =>
    deps.spawn({ command, args, cwd: deps.dataDir, env });
  const passive = (command: string) => new ClaudeConnection(spawn(command, passiveArgs()), deps);
  const resolve = () => resolveClaude(profile, env);
  const handover =
    deps.mcpHub === undefined ? null : new ClaudeMcpHandover({ ...deps, hub: deps.mcpHub });

  async function commandOutput(command: string, args: string[]) {
    const child = spawn(command, args);
    const completion = (async () => {
      child.closeStdin();
      let stdout = "";
      for await (const line of child.lines) stdout = (stdout + line + "\n").slice(-65_536);
      return { stdout, exit: await child.exited };
    })();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Claude probe command timed out")), 20_000);
    });
    try {
      return await Promise.race([completion, deadline]);
    } finally {
      clearTimeout(timer);
      await child.terminate(0);
    }
  }

  async function probe(): Promise<ProviderStatus> {
    const result: ProviderStatus = {
      profileId: profile.id,
      installed: false,
      version: null,
      signedIn: "unknown",
      binaryPath: null,
      models: [],
      warnings: [],
      checkedAt: deps.clock(),
    };
    for (const variable of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
      const isSet = Object.entries(env).some(
        ([name, value]) =>
          (process.platform === "win32" ? name.toUpperCase() : name) === variable &&
          value !== undefined &&
          value !== "",
      );
      if (isSet)
        result.warnings.push(
          variable + " is set: Claude Code will bill that API key instead of your subscription.",
        );
    }
    let command: string | null;
    try {
      command = resolve();
    } catch {
      result.warnings.push("Could not resolve the Claude executable.");
      return result;
    }
    if (command === null) return result;
    result.binaryPath = command;
    try {
      const { stdout, exit } = await commandOutput(command, ["--version"]);
      result.version =
        exit.code === 0
          ? (/^\s*(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?=\s|$)/.exec(stdout)?.[1] ?? null)
          : null;
    } catch {
      result.warnings.push("Could not run Claude --version.");
      return result;
    }
    if (result.version === null) {
      result.warnings.push("Claude --version did not return a version.");
      return result;
    }
    result.installed = true;
    if (!profile.lean) {
      handover
        ?.warm({ command, folder: deps.dataDir, env, sessionId: () => null })
        .catch((error: unknown) => deps.logger.debug("Claude plugins are unknown", { error }));
    }

    const [auth, init] = await Promise.allSettled([
      commandOutput(command, ["auth", "status"]),
      (async () => {
        const connection = passive(command);
        try {
          return readInitialization(await connection.request({ subtype: "initialize" }));
        } finally {
          await connection.terminate();
        }
      })(),
    ]);
    if (auth.status === "fulfilled") {
      const loggedIn = parseWireLine(auth.value.stdout)?.loggedIn;
      if (typeof loggedIn === "boolean") result.signedIn = loggedIn ? "yes" : "no";
      else result.warnings.push("Claude auth status did not report a login state.");
    } else result.warnings.push("Could not read Claude auth status.");
    if (init.status === "fulfilled") result.models = init.value.models;
    else result.warnings.push("Could not read Claude models.");
    return result;
  }

  async function readQuota() {
    try {
      const command = resolve();
      if (command === null) return null;
      const connection = passive(command);
      try {
        await connection.request({ subtype: "initialize" });
        const response = await connection.request({ subtype: "get_usage", skip_behaviors: true });
        return cliQuota(profile.id, deps.clock(), response);
      } finally {
        await connection.terminate();
      }
    } catch {
      deps.logger.debug("Claude quota is unavailable");
      return null;
    }
  }

  async function open(options: OpenSessionOptions): Promise<ProviderSession> {
    let session: ClaudeSession | undefined;
    let cleanup: (() => Promise<void>) | undefined;
    try {
      if (options.signal?.aborted === true)
        throw new ProviderError(claudeFailure("transport_error", "Claude startup was aborted."));
      const command = resolve();
      if (command === null)
        throw new ProviderError(
          claudeFailure("transport_error", "Claude executable was not found."),
        );
      const lean = isLeanSession(profile.lean, options);
      const projectOnly = keepsProjectServers(profile.lean, options);
      const mcp =
        lean && !projectOnly
          ? undefined
          : await handover?.open({
              command,
              folder: options.cwd,
              env: sessionEnv(env, options),
              projectOnly,
              sessionId: () => session?.nativeSessionId() ?? null,
            });
      cleanup = async () => mcp?.close();
      const { kept, policy } = await readLaunchSettings(env, options, {
        isLean: lean,
        keepsUserSettings: keepsUserSettings(profile.lean, options),
        isLight: projectOnly,
      });
      if (projectOnly && kept?.servers === undefined) {
        deps.logger.warn(
          "the owner's Claude Code settings could not be read, so this light session gets only the MCP servers that Uriel hands it",
        );
      }
      const ownEnv = kept?.standIn ? mergeEnv(process.platform, env, kept.standIn.env) : env;
      const launch = await prepareSessionArgs(options, lean, deps.dataDir, {
        kept,
        policy,
        ownerServers: mcp?.entries,
      });
      cleanup = async () => {
        await Promise.all([mcp?.close(), launch.cleanup()]);
      };
      options.signal?.throwIfAborted();
      session = new ClaudeSession(
        profile.id,
        // Under the policy no saved allow rule counts, so one for the project would ask again.
        policy === undefined ? options : { ...options, sessionGrantsOnly: true },
        deps,
        deps.spawn({
          command,
          args: launch.args,
          cwd: options.cwd,
          env: sessionEnv(ownEnv, options),
        }),
        cleanup,
        timeouts,
      );
      await session.initialize();
      options.signal?.throwIfAborted();
      const opened = session;
      mcp?.watch(() => opened.mcpStatus());
      return session;
    } catch (error) {
      try {
        if (session !== undefined) await session.close();
        else await cleanup?.();
      } catch {
        deps.logger.warn("Claude startup cleanup failed");
      }
      if (options.signal?.aborted === true) {
        throw new ProviderError(claudeFailure("transport_error", "Claude startup was aborted."));
      }
      if (error instanceof ProviderError) {
        const { class: kind, message, ...details } = error.failure;
        throw new ProviderError(claudeFailure(kind, message, details));
      }
      throw new ProviderError(claudeFailure("transport_error", "Could not start Claude CLI."));
    }
  }

  // Every session of a lean profile leaves out more than a light thread would.
  const capabilities = () =>
    profile.lean ? { ...CLAUDE_CAPABILITIES, lightThreads: undefined } : CLAUDE_CAPABILITIES;

  return { profile, capabilities, probe, readQuota, open };
}
