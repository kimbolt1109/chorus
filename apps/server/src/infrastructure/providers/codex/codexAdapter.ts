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

import { codexFailure } from "./codexFailure.js";
import { codexCapabilities, permissionSettings } from "./codexOptions.js";
import {
  CodexProcess,
  readCodexVersion,
  resolveCodexBinary,
  startupAborted,
} from "./codexProcess.js";
import { CodexSession } from "./codexSession.js";
import { mergeRateLimits, quotaSnapshot } from "./codexUsage.js";

const DISCOVERY_TIMEOUT_MS = 30_000;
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

export function createCodexAdapter(profile: ProviderProfile, deps: AdapterDeps): ProviderAdapter {
  return {
    profile,
    capabilities: codexCapabilities,
    probe: () => probe(profile, deps),
    readQuota: () => readQuota(profile, deps),
    open: (options) => open(profile, deps, options),
  };
}

async function probe(profile: ProviderProfile, deps: AdapterDeps): Promise<ProviderStatus> {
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

  try {
    status.version = await readCodexVersion(binaryPath, deps);
  } catch {
    status.warnings.push("Codex executable version check failed.");
  }
  let process: CodexProcess | undefined;
  try {
    process = new CodexProcess(binaryPath, dirname(binaryPath), profile, deps);
    const initialized = await process.initialize();
    status.version ??= initialized.version ?? null;
    if (status.version !== null && status.version !== RESEARCH_VERSION) {
      deps.logger.warn("Codex version differs from the adapter's protocol fixtures", {
        version: status.version,
      });
    }
    try {
      status.models = await readModels(process);
    } catch {
      status.warnings.push("Codex did not return its model catalog.");
    }
    try {
      const account = accountResponse.safeParse(
        await process.peer.request("account/read", {}, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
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
      await checkWindowsSandbox(process, status.warnings);
  } catch {
    status.warnings.push("Codex app-server discovery failed.");
  } finally {
    await closeDiscovery(process, deps);
  }
  return status;
}

async function readModels(process: CodexProcess): Promise<ModelInfo[]> {
  const models = new Map<string, { model: ModelInfo; isDefault: boolean }>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = cursor === null ? { includeHidden: true } : { includeHidden: true, cursor };
    const page = decodeModelPage(
      await process.peer.request("model/list", params, { timeoutMs: DISCOVERY_TIMEOUT_MS }),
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

async function checkWindowsSandbox(process: CodexProcess, warnings: string[]): Promise<void> {
  try {
    const response = z
      .object({ status: z.string() })
      .safeParse(
        await process.peer.request("windowsSandbox/readiness", undefined, { timeoutMs: 5000 }),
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
  let process: CodexProcess | undefined;
  try {
    process = new CodexProcess(binary, dirname(binary), profile, deps);
    await process.initialize();
    const raw = await process.peer.request("account/rateLimits/read", null, {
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
    await closeDiscovery(process, deps);
  }
}

async function closeDiscovery(process: CodexProcess | undefined, deps: AdapterDeps): Promise<void> {
  try {
    await process?.close();
  } catch {
    deps.logger.debug("Codex discovery process shutdown failed");
  }
}

async function open(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: OpenSessionOptions,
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
    session = new CodexSession(binary, profile, deps, options);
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
