import { existsSync, mkdirSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

import {
  ProviderError,
  ValidationError,
  type ModelInfo,
  type OpenSessionOptions,
  type PermissionMode,
  type ProviderAdapter,
  type ProviderProfile,
  type ProviderSession,
  type ProviderStatus,
  type UsageSnapshot,
} from "@chorus/core";

import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import { runCli, type CliRun } from "@/infrastructure/providers/acp/cliCommand.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { QWEN_CAPABILITIES, QwenSession, type QwenTimeouts } from "./qwenSession.js";

const DEFAULT_PROBE_MS = 20_000;
const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/;

const PERMISSION_MODES: Partial<Record<PermissionMode, string>> = {
  plan: "plan",
  ask: "default",
  auto: "auto",
};

export interface QwenAdapterOptions {
  timeouts?: QwenTimeouts;
}

/** Resolves the Qwen Code executable from profile override or PATH. */
export function resolveQwenBinary(
  profile: ProviderProfile,
  deps: Pick<AdapterDeps, "env">,
): string | null {
  if (profile.binaryPath !== null) {
    return profile.binaryPath === "" ? null : profile.binaryPath;
  }
  return findOnPath(["qwen"], { env: deps.env });
}

/** Maps a Chorus permission mode to Qwen Code's `--permission-mode` argument. */
export function mapQwenPermissionMode(mode: PermissionMode, profileId: string): string {
  const mapped = PERMISSION_MODES[mode];
  if (mapped === undefined) {
    throw new ValidationError(
      `permission mode "${mode}" is not supported by provider profile "${profileId}"`,
    );
  }
  return mapped;
}

/** Builds the headless stream-json CLI arguments for a Qwen Code session. */
export function buildQwenArgs(options: OpenSessionOptions, profileId: string): string[] {
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--input-format",
    "stream-json",
    "--model",
    options.model.model,
    "--permission-mode",
    mapQwenPermissionMode(options.mode, profileId),
  ];
  if (options.resume !== undefined) {
    args.push("--resume", options.resume.nativeSessionId);
  }
  return args;
}

/** Parses `qwen --list-models` stdout (JSON or text lines) into deduplicated ModelInfo entries. */
export function parseQwenModels(lines: readonly string[]): ModelInfo[] {
  const cleaned = lines.map((line) => stripVTControlCharacters(line));
  const joined = cleaned.join("\n").trim();
  if (joined === "") return [];

  if (joined.startsWith("[") || joined.startsWith("{")) {
    const jsonModels = tryParseJsonModels(joined);
    if (jsonModels !== null) return jsonModels;
  }

  const seen = new Map<string, ModelInfo>();
  for (const raw of cleaned) {
    const line = raw.trim();
    if (
      line === "" ||
      /^[-=─│┌┐└┘├┤┬┴┼*]+$/.test(line) ||
      line.endsWith(":") ||
      /^(?:loading|available|model(?:\s+id)?\s+name)\b/i.test(line)
    ) {
      continue;
    }
    const withoutBullet = line.replace(/^[-*•]\s+/, "").trim();
    const match = /^([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\s+(.*))?$/.exec(withoutBullet);
    if (match === null) continue;
    const id = match[1];
    if (id === undefined || /^(?:id|model|models|name|provider)$/i.test(id)) continue;
    if (!seen.has(id)) {
      seen.set(id, { id, label: id, efforts: [], quotaPool: null });
    }
  }
  return [...seen.values()];
}

function tryParseJsonModels(raw: string): ModelInfo[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const rows = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.models)
        ? parsed.models
        : isRecord(parsed) && Array.isArray(parsed.data)
          ? parsed.data
          : null;
    if (rows === null) return null;

    const seen = new Map<string, ModelInfo>();
    for (const row of rows) {
      if (typeof row === "string" && row.trim() !== "") {
        const id = row.trim();
        if (!seen.has(id)) seen.set(id, { id, label: id, efforts: [], quotaPool: null });
        continue;
      }
      if (!isRecord(row)) continue;
      const id = firstNonEmpty(row.id, row.model, row.name);
      if (id === undefined) continue;
      const label = firstNonEmpty(row.displayName, row.label, row.name) ?? id;
      const contextWindow =
        typeof row.contextWindow === "number" &&
        Number.isSafeInteger(row.contextWindow) &&
        row.contextWindow > 0
          ? row.contextWindow
          : typeof row.context_window === "number" &&
              Number.isSafeInteger(row.context_window) &&
              row.context_window > 0
            ? row.context_window
            : undefined;
      if (!seen.has(id)) {
        seen.set(id, {
          id,
          label,
          efforts: [],
          quotaPool: null,
          ...(contextWindow === undefined ? {} : { contextWindow }),
        });
      }
    }
    return [...seen.values()];
  } catch {
    return null;
  }
}

/** ProviderAdapter implementation for Alibaba Qwen Code CLI over stream-json stdio. */
export function createQwenAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: QwenAdapterOptions = {},
): ProviderAdapter {
  if (profile.kind !== "qwen") {
    throw new ValidationError(`profile "${profile.id}" is kind "${profile.kind}", not "qwen"`);
  }
  const probeMs = options.timeouts?.probeMs ?? DEFAULT_PROBE_MS;

  const runProbeCmd = (binary: string, args: string[]): Promise<CliRun> => {
    const cwd = deps.dataDir === "" ? "." : deps.dataDir;
    if (deps.dataDir !== "") mkdirSync(deps.dataDir, { recursive: true });
    return runCli(
      deps,
      { command: binary, args, cwd, env: deps.env, stderrTailBytes: 8192 },
      probeMs,
    );
  };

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
    const binary = resolveQwenBinary(profile, deps);
    if (binary === null || !existsSync(binary)) {
      status.warnings.push(`Could not find the ${profile.label} executable.`);
      return status;
    }
    status.installed = true;
    status.binaryPath = binary;

    const versionRun = await runProbeCmd(binary, ["--version"]);
    if (versionRun.timedOut) {
      status.warnings.push(`qwen --version did not finish within ${probeMs} ms`);
      return status;
    }
    const firstLine = versionRun.lines.find((line) => line.trim() !== "")?.trim();
    if (versionRun.exit?.code !== 0 || firstLine === undefined) {
      const detail = failureText(versionRun.stderr.trim(), 300);
      status.warnings.push(`qwen --version failed (exit ${versionRun.exit?.code}): ${detail}`);
      return status;
    }
    status.version = VERSION_PATTERN.exec(firstLine)?.[0] ?? firstLine;

    const modelsRun = await runProbeCmd(binary, ["--list-models"]);
    if (modelsRun.timedOut) {
      status.warnings.push(`qwen --list-models did not finish within ${probeMs} ms`);
      return status;
    }
    if (modelsRun.exit?.code !== 0) {
      const detail = failureText(modelsRun.stderr.trim(), 300);
      status.warnings.push(`qwen --list-models failed (exit ${modelsRun.exit?.code}): ${detail}`);
      return status;
    }
    status.models = parseQwenModels(modelsRun.lines);
    return status;
  }

  function readQuota(): Promise<UsageSnapshot | null> {
    return Promise.resolve(null);
  }

  async function open(openOptions: OpenSessionOptions): Promise<ProviderSession> {
    const args = buildQwenArgs(openOptions, profile.id);
    if (isAborted(openOptions.signal)) {
      throw new ProviderError({
        class: "transport_error",
        message: "Qwen startup was aborted.",
        retryable: false,
      });
    }
    const binary = resolveQwenBinary(profile, deps);
    if (binary === null) {
      throw new ProviderError({
        class: "transport_error",
        message: `Could not find the ${profile.label} executable.`,
        retryable: false,
      });
    }
    const proc = deps.spawn({
      command: binary,
      args,
      cwd: openOptions.cwd,
      env: deps.env,
    });
    const session = new QwenSession(profile.id, openOptions, deps, proc, options.timeouts);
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
          { class: "transport_error", message: "Qwen startup was aborted.", retryable: false },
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
    capabilities: () => QWEN_CAPABILITIES,
    probe,
    readQuota,
    open,
  };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstNonEmpty(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}
