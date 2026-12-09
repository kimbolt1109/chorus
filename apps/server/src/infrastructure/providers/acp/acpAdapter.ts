import { existsSync } from "node:fs";

import {
  ProviderError,
  ValidationError,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderProfile,
  type ProviderSession,
  type ProviderStatus,
  type UsageSnapshot,
} from "@chorus/core";

import { genericFlavor, type AcpFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import { AcpSession } from "@/infrastructure/providers/acp/acpSession.js";
import { DEFAULT_TIMEOUTS, type AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import { agyFlavor } from "@/infrastructure/providers/acp/agyFlavor.js";
import type { CliContext } from "@/infrastructure/providers/acp/cliCommand.js";
import { opencodeFlavor } from "@/infrastructure/providers/acp/opencodeFlavor.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

export interface AcpAdapterOptions {
  /** Overrides for the startup, request, idle and cancel timeouts (tests shorten them). */
  timeouts?: Partial<AcpTimeouts>;
}

/** The provider adapter for any Agent Client Protocol agent, with agy and opencode flavors. */
export function createAcpAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: AcpAdapterOptions = {},
): ProviderAdapter {
  if (profile.kind !== "acp") {
    throw new ValidationError(`profile "${profile.id}" is kind "${profile.kind}", not "acp"`);
  }
  const flavor = flavorFor(profile.flavor);
  const timeouts: AcpTimeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  const cliContext = (binary: string): CliContext => ({
    deps,
    binary,
    profileId: profile.id,
    timeoutMs: timeouts.requestMs,
  });

  return {
    profile,
    capabilities: () => flavor.capabilities(),

    async probe(): Promise<ProviderStatus> {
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
      const binary = flavor.findBinary(profile, deps);
      if (binary === null || !existsSync(binary)) {
        status.warnings.push(`the ${profile.label} executable was not found`);
        return status;
      }
      status.installed = true;
      status.binaryPath = binary;
      try {
        const result = await flavor.probe(cliContext(binary));
        status.version = result.version;
        status.models = result.models;
        status.warnings.push(...result.warnings);
        if (result.signedIn !== undefined) status.signedIn = result.signedIn;
        if (result.groups !== undefined) status.groups = result.groups;
      } catch (error) {
        status.warnings.push(failureText(`the probe failed: ${describe(error)}`, 400));
      }
      return status;
    },

    async readQuota(): Promise<UsageSnapshot | null> {
      const binary = flavor.findBinary(profile, deps);
      if (binary === null || !existsSync(binary)) return null;
      return flavor.readQuota(cliContext(binary));
    },

    open: (openOptions) => openSession(profile, deps, flavor, timeouts, openOptions),
  };
}

function flavorFor(id: ProviderProfile["flavor"]): AcpFlavor {
  if (id === "agy") return agyFlavor;
  if (id === "opencode") return opencodeFlavor;
  return genericFlavor;
}

async function openSession(
  profile: ProviderProfile,
  deps: AdapterDeps,
  flavor: AcpFlavor,
  timeouts: AcpTimeouts,
  options: OpenSessionOptions,
): Promise<ProviderSession> {
  const mapping = flavor.mapMode(options.mode);
  if (mapping === null || !flavor.capabilities().permissionModes.includes(options.mode)) {
    throw new ValidationError(
      `permission mode "${options.mode}" is not supported by provider profile "${profile.id}"`,
    );
  }
  const binary = flavor.findBinary(profile, deps);
  if (binary === null) throw startFailure(`could not find the ${profile.label} executable`);
  if (isAborted(options.signal)) throw startFailure("opening the session was aborted");

  let launch;
  try {
    launch = flavor.launch({ profile, deps, binary, mode: mapping });
  } catch (error) {
    throw startFailure(`could not prepare the launch: ${describe(error)}`, error);
  }
  const proc = deps.spawn({
    command: launch.command,
    args: launch.args,
    cwd: options.cwd,
    env: launch.env,
  });
  const session = new AcpSession({ profile, deps, flavor, proc, timeouts });
  const onAbort = (): void => void session.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await session.start(options, mapping);
  } catch (error) {
    if (options.signal?.aborted === true)
      throw startFailure("opening the session was aborted", error);
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
  return session;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

function startFailure(message: string, cause?: unknown): ProviderError {
  return new ProviderError(
    { class: "transport_error", message, retryable: false },
    cause === undefined ? undefined : { cause },
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
