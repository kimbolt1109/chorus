import { join } from "node:path";

import type {
  Effort,
  ModelInfo,
  PermissionMode,
  ProviderCapabilities,
  UsageSnapshot,
} from "@chorus/core";

import { findOnPath } from "@/infrastructure/process/findExecutable.js";
import {
  limitCapabilities,
  type AcpFlavor,
  type ModeMapping,
  type ProbeResult,
} from "@/infrastructure/providers/acp/acpFlavor.js";
import type { ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  genericToolFacts,
  type ToolCallFacts,
} from "@/infrastructure/providers/acp/acpToolCalls.js";
import { buildAgyLaunch } from "@/infrastructure/providers/acp/agyLaunch.js";
import {
  agyPoolForModel,
  classifyAgyReply,
  parseAgyUsage,
} from "@/infrastructure/providers/acp/agyUsage.js";
import {
  readCliVersion,
  runCli,
  shortCommand,
  type CliContext,
} from "@/infrastructure/providers/acp/cliCommand.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";

const MIN_VERSION = [1, 5, 22] as const;
const QUOTA_STDERR_TAIL_CHARS = 500;
const EFFORT_ORDER: readonly Effort[] = ["low", "medium", "high", "xhigh"];
const MODEL_SUFFIX = /^(.+)-(low|medium|high|xhigh)$/;
const NAME_SUFFIX = /^(.*?)\s*\((low|medium|high|xhigh|extra)\)$/i;

const CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["ask", "edits", "auto", "full"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: true,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: true,
  supportsImages: true,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: true,
};

/**
 * Chorus mode -> agy's toolPermission profile plus session mode (research sections 7.3, 14).
 * `plan` is not offered: agy's plan mode is not a verified read-only guarantee. Under
 * request-review workspace edits are not gated, which is exactly Chorus's `edits`.
 */
const MODES: Partial<Record<PermissionMode, ModeMapping>> = {
  ask: { level: "strict", sessionModes: ["default"] },
  edits: { level: "request-review", sessionModes: ["default"] },
  auto: { level: "request-review", sessionModes: ["auto", "default"] },
  full: { level: "always-proceed", sessionModes: ["default"] },
};

export const agyFlavor: AcpFlavor = {
  id: "agy",
  clientName: "chorus",
  reapplyOnResume: true,
  repliesEndWithUsageUpdate: true,
  acceptsUnadvertisedHttpMcp: true,
  supportsStdioMcp: false,
  capabilities: () => CAPABILITIES,
  sessionCapabilities: (agent) => limitCapabilities(CAPABILITIES, agent),
  findBinary: (profile, deps) => {
    if (profile.binaryPath !== null) return profile.binaryPath;
    const onPath = findOnPath(["agy"], { env: deps.env });
    if (onPath !== null) return onPath;
    const localAppData = deps.env.LOCALAPPDATA;
    if (localAppData === undefined || localAppData === "") return null;
    return findOnPath(["agy"], { env: { PATH: join(localAppData, "agy", "bin") } });
  },
  mapMode: (mode) => MODES[mode] ?? null,
  launch: buildAgyLaunch,
  probe: probeAgy,
  readQuota: readAgyQuota,
  classifyReply: classifyAgyReply,
  normalizeToolCall: normalizeAgyToolCall,
  systemPromptMeta: (text, agent) =>
    agent.advertisesSystemPromptAppend
      ? { antigravity: { systemPrompt: { append: text } } }
      : undefined,
};

async function probeAgy(context: CliContext): Promise<ProbeResult> {
  const agy = { ...context, env: { ...context.deps.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } };
  const [version, models] = await Promise.all([readCliVersion(agy), listAgyModels(agy)]);
  const warnings = [...version.warnings, ...models.warnings];
  if (version.version !== null && isOlderThanMinimum(version.version)) {
    warnings.push(`agy ${MIN_VERSION.join(".")} or newer is required (quota reading, fork)`);
  }
  return { version: version.version, models: models.models, warnings };
}

async function listAgyModels(
  context: CliContext,
): Promise<{ models: ModelInfo[]; warnings: string[] }> {
  const run = await runCli(context.deps, shortCommand(context, ["models"]), context.timeoutMs);
  if (run.timedOut) {
    return { models: [], warnings: [`agy models did not finish within ${context.timeoutMs} ms`] };
  }
  if (run.exit?.code !== 0) {
    const detail = failureText(run.stderr.trim(), 300);
    return { models: [], warnings: [`agy models failed (exit ${run.exit?.code}): ${detail}`] };
  }
  return { models: parseAgyModels(run.lines), warnings: [] };
}

/** Groups agy's `id<TAB>name` lines (effort baked into each id) into one entry per model family. */
export function parseAgyModels(lines: readonly string[]): ModelInfo[] {
  const families = new Map<string, ModelInfo>();
  for (const line of lines) {
    const [id, name] = line.split("\t").map((part) => part.trim());
    if (id === undefined || id === "") continue;
    const suffix = MODEL_SUFFIX.exec(id);
    const family = suffix?.[1] ?? id;
    const effort = suffix?.[2] as Effort | undefined;
    let info = families.get(family);
    if (info === undefined) {
      const label = (name ?? id).replace(NAME_SUFFIX, "$1");
      info = { id: family, label, efforts: [], quotaPool: agyPoolForModel(family) };
      families.set(family, info);
    }
    if (effort !== undefined && !info.efforts.includes(effort)) info.efforts.push(effort);
  }
  for (const info of families.values()) {
    info.efforts.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    if (info.efforts.includes("high")) info.defaultEffort = "high";
  }
  return [...families.values()];
}

async function readAgyQuota(context: CliContext): Promise<UsageSnapshot | null> {
  const agy = { ...context, env: { ...context.deps.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } };
  let run;
  try {
    run = await runCli(agy.deps, shortCommand(agy, ["usage", "--json"]), agy.timeoutMs);
  } catch (error) {
    agy.deps.logger.warn("agy usage could not run", {
      profileId: agy.profileId,
      detail: failureText(error instanceof Error ? error.message : String(error), 300),
    });
    return null;
  }
  const stderr = redactedTail(run.stderr, QUOTA_STDERR_TAIL_CHARS);
  if (run.timedOut) {
    agy.deps.logger.warn(`agy usage did not finish within ${agy.timeoutMs} ms`, {
      profileId: agy.profileId,
      stderr,
    });
    return null;
  }
  if (run.exit?.code !== 0) {
    agy.deps.logger.warn(`agy usage failed (exit ${run.exit?.code})`, {
      profileId: agy.profileId,
      stderr,
    });
    return null;
  }
  try {
    return parseAgyUsage(run.lines.join("\n"), agy.profileId, agy.deps.clock());
  } catch (error) {
    agy.deps.logger.warn("agy usage --json returned an unexpected shape", {
      profileId: agy.profileId,
      stderr,
      detail: failureText(error instanceof Error ? error.message : String(error), 300),
    });
    return null;
  }
}

/** agy adds `name`/`args`, keeps shell input in `CommandLine`, and tags MCP calls by title. */
export function normalizeAgyToolCall(record: ToolCallRecord): ToolCallFacts {
  const facts = genericToolFacts(record);
  const input = asRecord(record.rawInput);
  if (typeof input.CommandLine === "string") facts.command = input.CommandLine;
  const shown = { ...input };
  delete shown.toolSummary;
  facts.input = shown;
  const paths = [input.Path, input.TargetFile, input.AbsolutePath].filter(
    (value): value is string => typeof value === "string",
  );
  if (paths.length > 0) facts.paths = paths;
  const mcpName = mcpToolName(record, input);
  if (mcpName !== null) {
    facts.isMcp = true;
    facts.toolName = mcpName;
  }
  return facts;
}

function mcpToolName(record: ToolCallRecord, input: Record<string, unknown>): string | null {
  if (typeof input.ServerName === "string" && typeof input.ToolName === "string") {
    return `${input.ServerName}.${input.ToolName}`;
  }
  const title = record.title ?? "";
  const mcpTool = /^MCP Tool (.+)$/.exec(title);
  if (mcpTool?.[1] !== undefined) return mcpTool[1];
  const run = /^Run (mcp_.+?)\??$/.exec(title);
  return run?.[1] ?? null;
}

function isOlderThanMinimum(version: string): boolean {
  const parts = version.split(/[.+-]/).slice(0, 3).map(Number);
  for (let index = 0; index < MIN_VERSION.length; index += 1) {
    const have = parts[index];
    const need = MIN_VERSION[index] ?? 0;
    if (have === undefined || Number.isNaN(have)) return false;
    if (have !== need) return have < need;
  }
  return false;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
