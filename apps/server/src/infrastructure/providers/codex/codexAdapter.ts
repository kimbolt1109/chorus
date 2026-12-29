import { dirname } from "node:path";

import {
  EffortSchema,
  ProviderError,
  type ModelInfo,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderProfile,
  type ProviderStatus,
  type UsageSnapshot,
} from "@chorus/core";
import { z } from "zod";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { codexFailure, redactText } from "./codexFailure.js";
import { readCodexGuardHooks } from "./codexGuardHooks.js";
import { LeanMcpServers } from "./codexLeanServers.js";
import { codexCapabilities, permissionSettings } from "./codexOptions.js";
import {
  CodexProcess,
  type CodexFeature,
  DISCOVERY_TIMEOUT_MS,
  readCodexVersion,
  resolveCodexBinary,
  startupAborted,
} from "./codexProcess.js";
import { CodexSession, type CodexTimeouts } from "./codexSession.js";
import { mergeRateLimits, quotaSnapshot } from "./codexUsage.js";

const RESEARCH_VERSION = "0.173.0";

// Decode the fields Chorus consumes from ModelListResponse, Model and GetAccountResponse.
const modelPage = z.object({ data: z.array(z.unknown()), nextCursor: z.string().nullish() });
const modelRow = z.object({
  id: z.string().min(1),
  displayName: z.string().optional(),
  hidden: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  defaultReasoningEffort: z.string().nullish(),
  supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional(),
});
const accountResponse = z.object({ account: z.object({ type: z.string() }).nullable() });

export function decodeModelPage(
  raw: unknown,
):
  | { models: Array<{ model: ModelInfo; isDefault: boolean }>; nextCursor: string | null }
  | undefined {
  const { data } = modelPage.safeParse(raw);
  if (data === undefined) return undefined;
  const models = data.data.flatMap((row) => {
    const model = modelRow.safeParse(row).data;
    if (model === undefined || model.hidden === true) return [];
    const efforts = (model.supportedReasoningEfforts ?? []).flatMap(({ reasoningEffort }) => {
      const effort = EffortSchema.safeParse(reasoningEffort).data;
      return effort === undefined ? [] : [effort];
    });
    return [
      {
        isDefault: model.isDefault === true,
        model: {
          id: model.id,
          label: model.displayName ?? model.id,
          efforts,
          defaultEffort: EffortSchema.safeParse(model.defaultReasoningEffort).data,
          quotaPool: null,
        },
      },
    ];
  });
  return { models, nextCursor: data.nextCursor ?? null };
}

export function createCodexAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  timeouts: CodexTimeouts = {},
): ProviderAdapter {
  const leanServers = new LeanMcpServers(profile, deps);
  return {
    profile,
    capabilities: () => codexCapabilities(profile),
    probe: () => probe(profile, deps, leanServers),
    readQuota: () => readQuota(profile, deps),
    open: (options) => open(profile, deps, options, leanServers, timeouts),
  };
}

async function probe(
  profile: ProviderProfile,
  deps: AdapterDeps,
  leanServers: LeanMcpServers,
): Promise<ProviderStatus> {
  const binaryPath = resolveCodexBinary(profile, deps.env);
  const status: ProviderStatus = {
    profileId: profile.id,
    binaryPath,
    installed: binaryPath !== null,
    version: null,
    signedIn: "unknown",
    models: [],
    warnings: [],
    checkedAt: deps.clock(),
  };
  if (binaryPath === null) return status;
  const cwd = dirname(binaryPath);
  leanServers.invalidateAll();

  try {
    status.version = await readCodexVersion(binaryPath, deps);
  } catch {
    status.warnings.push("Codex executable version check failed.");
  }
  let appServer: CodexProcess | undefined;
  try {
    appServer = new CodexProcess(binaryPath, cwd, profile, deps);
    const initialized = await appServer.initialize();
    status.version ??= initialized.version ?? null;
    if (status.version !== null && status.version !== RESEARCH_VERSION) {
      deps.logger.warn("Codex version differs from the adapter's protocol fixtures", {
        version: redactText(status.version),
      });
    }
    try {
      status.models = await readModels(appServer);
    } catch {
      status.warnings.push("Codex did not return its model catalog.");
    }
    try {
      const account = accountResponse.safeParse(
        await appServer.peer.request("account/read", {}, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
      ).data;
      if (account === undefined) status.warnings.push("Codex did not return its account status.");
      else if (account.account === null) status.signedIn = "no";
      else {
        status.signedIn = "yes";
        if (account.account.type !== "chatgpt")
          status.warnings.push("Codex is using an account outside the ChatGPT subscription.");
      }
    } catch {
      status.warnings.push("Codex did not return its account status.");
    }
    if (initialized.platformFamily === "windows")
      await checkWindowsSandbox(appServer, status.warnings);
    if (profile.lean) {
      try {
        status.warnings.push(...(await leanServers.refresh(appServer, cwd)));
      } catch {
        status.warnings.push("Codex could not read user MCP server names for lean mode.");
      }
    }
  } catch {
    status.warnings.push("Codex app-server discovery failed.");
  } finally {
    await closeDiscovery(appServer, deps);
  }
  return status;
}

async function readModels(appServer: CodexProcess): Promise<ModelInfo[]> {
  const models = new Map<string, { model: ModelInfo; isDefault: boolean }>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = cursor === null ? { includeHidden: true } : { includeHidden: true, cursor };
    const page = decodeModelPage(
      await appServer.peer.request("model/list", params, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
    );
    if (page === undefined) throw new Error("Malformed Codex model list");
    for (const row of page.models) models.set(row.model.id, row);
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (cursors.has(cursor)) throw new Error("Codex repeated a model cursor");
      cursors.add(cursor);
    }
  } while (cursor !== null);
  return Array.from(models.values())
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map(({ model }) => model);
}

async function checkWindowsSandbox(appServer: CodexProcess, warnings: string[]): Promise<void> {
  try {
    const response = z
      .object({ status: z.string() })
      .safeParse(
        await appServer.peer.request("windowsSandbox/readiness", undefined, { timeoutMs: 5000 }),
      ).data;
    if (response?.status !== "ready")
      warnings.push("Codex did not report that its Windows sandbox is ready.");
  } catch {
    warnings.push("Codex did not report that its Windows sandbox is ready.");
  }
}

async function readQuota(
  profile: ProviderProfile,
  deps: AdapterDeps,
): Promise<UsageSnapshot | null> {
  const binary = resolveCodexBinary(profile, deps.env);
  if (binary === null) return null;
  let appServer: CodexProcess | undefined;
  try {
    appServer = new CodexProcess(binary, dirname(binary), profile, deps);
    await appServer.initialize();
    const raw = await appServer.peer.request("account/rateLimits/read", null, {
      timeoutMs: DISCOVERY_TIMEOUT_MS,
    });
    const limits = mergeRateLimits(raw);
    return limits === undefined
      ? null
      : quotaSnapshot(limits, profile.id, deps.clock(), "cli-call");
  } catch {
    deps.logger.debug("Codex quota is unavailable");
    return null;
  } finally {
    await closeDiscovery(appServer, deps);
  }
}

async function closeDiscovery(
  appServer: CodexProcess | undefined,
  deps: AdapterDeps,
): Promise<void> {
  try {
    await appServer?.close();
  } catch {
    deps.logger.debug("Codex discovery process shutdown failed");
  }
}

/**
 * The names of the MCP servers a lean start turns off, or undefined for a normal one. A Codex that
 * knows fewer features refuses to start lean. The owner can ask for lean in the profile, and then
 * that is an error; for a team it only saves memory, so the work goes on without it.
 */
async function leanStart(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: OpenSessionOptions,
  leanServers: LeanMcpServers,
  binary: string,
): Promise<readonly string[] | undefined> {
  if (!profile.lean && options.lean !== true) return undefined;
  try {
    return await leanServers.forSession(binary, options.cwd, options.signal);
  } catch (error) {
    if (profile.lean || options.signal?.aborted) throw error;
    deps.logger.warn(
      "Codex could not start lean, so this session has the owner's hooks, plugins and MCP servers",
      { cwd: options.cwd },
    );
    return undefined;
  }
}

/**
 * What a session leaves on although it is lean or was asked to run no hooks. Where another agent
 * wrote to the folder, only the owner's own hooks count.
 */
async function keptFeatures(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: OpenSessionOptions,
): Promise<CodexFeature[]> {
  if (!profile.lean && options.lean !== true && options.disableHooks !== true) return [];
  const guards = await readCodexGuardHooks(deps.env, options.cwd);
  if (guards.plugins) return ["hooks", "plugins"];
  return guards.owner || (guards.project && options.disableHooks !== true) ? ["hooks"] : [];
}

async function open(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: OpenSessionOptions,
  leanServers: LeanMcpServers,
  timeouts: CodexTimeouts,
): Promise<CodexSession> {
  permissionSettings(options.mode, profile.id);
  if (options.signal?.aborted) throw startupAborted();
  const binary = resolveCodexBinary(profile, deps.env);
  if (binary === null)
    throw new ProviderError({
      class: "transport_error",
      message: "Native Codex executable was not found",
      retryable: false,
    });
  let session: CodexSession | undefined;
  try {
    const [userMcpNames, keepFeatures] = await Promise.all([
      leanStart(profile, deps, options, leanServers, binary),
      keptFeatures(profile, deps, options),
    ]);
    if (options.signal?.aborted) throw startupAborted();
    const start = { userMcpNames, keepFeatures };
    session = new CodexSession(binary, profile, deps, options, start, timeouts);
    await session.initialize();
    return session;
  } catch (error) {
    try {
      await session?.close();
    } catch {
      deps.logger.debug("Codex startup process shutdown failed");
    }
    throw new ProviderError(codexFailure(error));
  }
}
