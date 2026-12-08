import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import {
  ProviderError,
  ValidationError,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderSession,
  type ProviderStatus,
  type UsageSnapshot,
} from "@chorus/core";

import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { type TuiBridgeOptions } from "./tuiBridgeConfig.js";
import { TuiBridgeSession } from "./tuiBridgeSession.js";

export type { TuiBridgeOptions, TuiPromptDelivery } from "./tuiBridgeConfig.js";
export { buildTuiArgs, cleanTuiOutput } from "./tuiBridgeConfig.js";

export interface ResolvedTuiCommand {
  readonly command: string;
  readonly baseArgs: readonly string[];
}

/** Resolves the binary and base arguments for a generic TUI/CLI profile. */
export function resolveTuiCommand(
  profile: ProviderProfile,
  deps: Pick<AdapterDeps, "env">,
): ResolvedTuiCommand | null {
  const tokens = profile.tuiCommand ?? [];
  const rawCommand =
    profile.binaryPath !== null && profile.binaryPath.trim() !== ""
      ? profile.binaryPath.trim()
      : tokens[0]?.trim();
  if (rawCommand === undefined || rawCommand === "") {
    return null;
  }
  const baseArgs = tokens.slice(1);
  if (isAbsolute(rawCommand)) {
    return { command: rawCommand, baseArgs };
  }
  const resolved = findOnPath([rawCommand], { env: deps.env });
  if (resolved === null) {
    return null;
  }
  return { command: resolved, baseArgs };
}

function resolveDelivery(baseArgs: readonly string[], options: TuiBridgeOptions): "stdin" | "arg" {
  if (options.promptDelivery === "arg") return "arg";
  if (options.promptDelivery === "stdin") return "stdin";
  const hasPlaceholder = baseArgs.some(
    (arg) => arg.includes("{prompt}") || arg.includes("{{prompt}}"),
  );
  return hasPlaceholder ? "arg" : "stdin";
}

function buildCapabilities(
  baseArgs: readonly string[],
  options: TuiBridgeOptions,
): ProviderCapabilities {
  const delivery = resolveDelivery(baseArgs, options);
  const hasModelPlaceholder = baseArgs.some(
    (arg) => arg.includes("{model}") || arg.includes("{{model}}"),
  );
  return {
    permissionModes: ["auto"],
    supportsInterrupt: true,
    supportsResume: false,
    supportsFork: false,
    supportsSteer: false,
    supportsModelSwitch:
      delivery === "arg" && (hasModelPlaceholder || options.modelFlag !== undefined),
    supportsModeSwitch: false,
    supportsApprovals: false,
    supportsQuestions: false,
    supportsSystemPromptAppend: false,
    supportsMcpInjection: false,
    supportsImages: false,
    streamsCommandOutput: false,
    hasBackgroundWork: false,
    reportsQuota: false,
  };
}

/** Universal ProviderAdapter bridging any CLI/TUI coding agent configured via `profile.tuiCommand`. */
export function createTuiBridgeAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  bridgeOptions: TuiBridgeOptions = {},
): ProviderAdapter {
  if (profile.kind !== "tui") {
    throw new ValidationError(`profile "${profile.id}" is kind "${profile.kind}", not "tui"`);
  }

  const baseArgs = profile.tuiCommand?.slice(1) ?? [];
  const capabilities = buildCapabilities(baseArgs, bridgeOptions);

  async function probe(): Promise<ProviderStatus> {
    const status: ProviderStatus = {
      profileId: profile.id,
      installed: false,
      version: null,
      signedIn: "unknown",
      binaryPath: null,
      models: [],
      warnings: [],
      checkedAt: deps.clock(),
    };

    const hasCommand =
      (profile.binaryPath !== null && profile.binaryPath.trim() !== "") ||
      (profile.tuiCommand !== undefined &&
        profile.tuiCommand.length > 0 &&
        profile.tuiCommand[0] !== undefined &&
        profile.tuiCommand[0].trim() !== "");
    if (!hasCommand) {
      status.warnings.push(`Profile "${profile.id}" has no tuiCommand or binaryPath configured.`);
      return status;
    }

    const resolved = resolveTuiCommand(profile, deps);
    if (resolved === null || !existsSync(resolved.command)) {
      status.warnings.push(`Could not find executable for ${profile.label}.`);
      return status;
    }
    status.installed = true;
    status.binaryPath = resolved.command;
    return status;
  }

  function readQuota(): Promise<UsageSnapshot | null> {
    return Promise.resolve(null);
  }

  async function open(openOptions: OpenSessionOptions): Promise<ProviderSession> {
    if (!capabilities.permissionModes.includes(openOptions.mode)) {
      throw new ValidationError(
        `permission mode "${openOptions.mode}" is not supported by provider profile "${profile.id}"`,
      );
    }
    if (isAborted(openOptions.signal)) {
      throw new ProviderError({
        class: "transport_error",
        message: "TUI bridge startup was aborted.",
        retryable: false,
      });
    }
    const resolved = resolveTuiCommand(profile, deps);
    if (resolved === null) {
      throw new ProviderError({
        class: "transport_error",
        message: `Could not find executable for ${profile.label}.`,
        retryable: false,
      });
    }
    const delivery = resolveDelivery(resolved.baseArgs, bridgeOptions);
    const session = new TuiBridgeSession({
      profileId: profile.id,
      command: resolved.command,
      baseArgs: resolved.baseArgs,
      delivery,
      capabilities,
      options: openOptions,
      bridgeOptions,
      deps,
    });
    const onAbort = (): void => {
      void session.abort();
    };
    openOptions.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await session.initialize();
      return session;
    } catch (error) {
      await session.abort();
      if (isAborted(openOptions.signal)) {
        throw new ProviderError(
          {
            class: "transport_error",
            message: "TUI bridge startup was aborted.",
            retryable: false,
          },
          { cause: error },
        );
      }
      throw error;
    } finally {
      openOptions.signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    profile,
    capabilities: () => capabilities,
    probe,
    readQuota,
    open,
  };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}
