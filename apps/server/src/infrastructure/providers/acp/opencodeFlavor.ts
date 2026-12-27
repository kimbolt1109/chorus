import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Effort, PermissionMode, ProviderCapabilities } from "@chorus/core";

import { findOnPath, npmGlobalRoot } from "@/infrastructure/process/findExecutable.js";
import {
  limitCapabilities,
  type AcpFlavor,
  type ModeMapping,
  type ProbeResult,
} from "@/infrastructure/providers/acp/acpFlavor.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";
import {
  readCliVersion,
  runCli,
  shortCommand,
  type CliContext,
} from "@/infrastructure/providers/acp/cliCommand.js";
import {
  buildOpencodeCatalog,
  flatOpencodeModels,
  parseOpencodeAuthList,
  parseOpencodeEfforts,
  parseOpencodeModelIds,
  type OpencodeCredential,
} from "@/infrastructure/providers/acp/opencodeCatalog.js";
import { readOnlyConfigContent } from "@/infrastructure/providers/acp/opencodeReadOnly.js";
import { failureText } from "@/infrastructure/providers/acp/redact.js";

/**
 * The OpenCode releases the read-only rules are trusted on: 2.4.6, which they were checked on,
 * and later 2.x. The rule format is 2.x's, so 3.0.0 and above are refused until checked.
 */
const READ_ONLY_MAJOR = 2;
const MIN_READ_ONLY_VERSION = [2, 4, 6] as const;
const MODEL_API_TIMEOUT_MS = 6000;
const MODEL_API_RETRY_DELAYS_MS = [0, 500, 1000] as const;

const CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["auto", "plan"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: true,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: false,
  supportsMcpInjection: true,
  supportsImages: true,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: false,
};

/**
 * `auto` is OpenCode's `build` agent. `plan` is its `plan` agent, which on its own only denies
 * edits and still runs shell commands, so it is launched with the read-only rules of
 * `opencodeReadOnly.ts` and Chorus also declines any non-read permission request.
 */
const MODES: Partial<Record<PermissionMode, ModeMapping>> = {
  auto: { level: null, sessionModes: ["build"] },
  plan: { level: "read-only", sessionModes: ["plan"], readOnly: true },
};

export const opencodeFlavor: AcpFlavor = {
  id: "opencode",
  clientName: "chorus",
  reapplyOnResume: true,
  confirmSelection: true,
  effortPolicy: "exact",
  repliesEndWithUsageUpdate: false,
  acceptsUnadvertisedHttpMcp: false,
  supportsStdioMcp: true,
  capabilities: () => CAPABILITIES,
  sessionCapabilities: (agent) => limitCapabilities(CAPABILITIES, agent),
  findBinary: (profile, deps) => {
    if (profile.binaryPath !== null) return profile.binaryPath;
    const onPath = findOnPath(["opencode"], { env: deps.env });
    if (onPath !== null) return onPath;
    const root = npmGlobalRoot(deps.env);
    if (root === null) return null;
    return findOnPath(["opencode"], { env: { PATH: join(root, "@opencode", "cli", "bin") } });
  },
  mapMode: (mode) => MODES[mode] ?? null,
  refuseMode: (agent, mapping) => {
    if (mapping.readOnly !== true) return null;
    if (agent.version !== null && isReadOnlyVersion(agent.version)) return null;
    return `read-only mode needs OpenCode ${MIN_READ_ONLY_VERSION.join(".")} or newer, below ${READ_ONLY_MAJOR + 1}.0.0 (this one reports ${agent.version ?? "no version"})`;
  },
  launch: ({ binary, deps, mode }) => ({
    command: binary,
    args: ["acp"],
    env:
      mode.readOnly === true
        ? {
            ...deps.env,
            OPENCODE_CONFIG_CONTENT: readOnlyConfigContent(deps.env.OPENCODE_CONFIG_CONTENT),
          }
        : deps.env,
  }),
  probe: probeOpencode,
  readQuota: () => Promise.resolve(null),
  classifyReply: () => null,
  normalizeToolCall: genericToolFacts,
  nameLastingGrant,
  systemPromptMeta: () => undefined,
};

/**
 * Its request does not name the rule that an "always" saves. Seen on 2.6.6: `git push *` for
 * `git push`, `*` for a file change and the whole site for a page, each for all folders of the
 * repository.
 */
function nameLastingGrant(kind: string | undefined): string {
  switch (kind) {
    case "execute":
      return "Always allow commands like this, with any options, in this repository";
    case "edit":
    case "delete":
    case "move":
      return "Always allow every file change, in this repository";
    case "fetch":
      return "Always allow pages of this site, in this repository";
    default:
      return "Always allow requests like this, in this repository";
  }
}

/**
 * `--version`, the model catalog and the credential list are independent, so they run together
 * (three private servers started one after another took about 4.3 s). A credential list that
 * cannot be read is a warning: the models are then listed flat and sign-in stays unknown.
 */
async function probeOpencode(context: CliContext): Promise<ProbeResult> {
  const [version, catalog, auth] = await Promise.all([
    readCliVersion(context),
    readCatalogIds(context),
    readCredentials(context),
  ]);
  if (version.version === null) return { version: null, models: [], warnings: version.warnings };
  const warnings = [...version.warnings, ...catalog.warnings, ...auth.warnings];
  if (catalog.ids === null) return { version: version.version, models: [], warnings };
  const metadata =
    supportsModelApi(version.version) && catalog.ids.length > 0
      ? await readCatalogEfforts(context, new Set(catalog.ids))
      : undefined;
  if (metadata?.warning !== undefined) warnings.push(metadata.warning);
  if (auth.credentials === null) {
    return {
      version: version.version,
      models: flatOpencodeModels(catalog.ids, metadata?.efforts),
      warnings,
    };
  }

  const { models, groups } = buildOpencodeCatalog(catalog.ids, auth.credentials, metadata?.efforts);
  const connected = groups.some((group) => group.connected);
  if (!connected) warnings.push(noVendorConnectedWarning(auth.credentials.length));
  return {
    version: version.version,
    models,
    groups,
    signedIn: connected ? "yes" : "unknown",
    warnings,
  };
}

function supportsModelApi(version: string): boolean {
  const [major, minor] = version.split(".").map(Number);
  return major !== undefined && minor !== undefined && (major > 2 || (major === 2 && minor >= 5));
}

async function readCatalogEfforts(
  context: CliContext,
  ids: ReadonlySet<string>,
): Promise<{ efforts: Map<string, Effort[]>; warning?: string }> {
  const efforts = new Map<string, Effort[]>();
  const budgetMs = Math.min(context.timeoutMs, MODEL_API_TIMEOUT_MS);
  const deadline = performance.now() + budgetMs;
  const unavailable = "opencode model.list could not read effort metadata";
  try {
    const command = shortCommand(context, [
      "api",
      "model.list",
      "--param",
      `location[directory]=${resolve(context.deps.dataDir)}`,
    ]);
    // A cold CLI can report a partial catalogue while its provider plugins are loading.
    for (const retryDelay of MODEL_API_RETRY_DELAYS_MS) {
      const waitMs = Math.min(retryDelay, Math.floor(budgetMs / 4));
      if (performance.now() + waitMs >= deadline) break;
      if (waitMs > 0) await delay(waitMs);
      const remainingMs = Math.floor(deadline - performance.now());
      if (remainingMs <= 0) break;
      const run = await runCli(context.deps, command, remainingMs);
      if (run.timedOut)
        return { efforts, warning: "opencode model.list timed out reading efforts" };
      if (run.exit?.code !== 0) return { efforts, warning: unavailable };
      const received = parseOpencodeEfforts(run.lines, ids);
      if (received === null) return { efforts, warning: unavailable };
      for (const [id, levels] of received) efforts.set(id, levels);
      if (efforts.size === ids.size) return { efforts };
    }
  } catch {
    return { efforts, warning: unavailable };
  }
  return { efforts, warning: "opencode model.list returned incomplete effort metadata" };
}

async function readCatalogIds(
  context: CliContext,
): Promise<{ ids: string[] | null; warnings: string[] }> {
  const run = await runCli(
    context.deps,
    shortCommand(context, ["models", "--standalone"]),
    context.timeoutMs,
  );
  if (run.timedOut) {
    return {
      ids: null,
      warnings: [`opencode models did not finish within ${context.timeoutMs} ms`],
    };
  }
  if (run.exit?.code !== 0) {
    const detail = failureText(run.stderr.trim(), 300);
    return {
      ids: null,
      warnings: [`opencode models failed (exit ${run.exit?.code}): ${detail}`],
    };
  }
  return { ids: parseOpencodeModelIds(run.lines), warnings: [] };
}

async function readCredentials(
  context: CliContext,
): Promise<{ credentials: OpencodeCredential[] | null; warnings: string[] }> {
  let run;
  try {
    run = await runCli(
      context.deps,
      shortCommand(context, ["auth", "list", "--standalone"]),
      context.timeoutMs,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      credentials: null,
      warnings: [failureText(`opencode auth list could not run: ${reason}`, 300)],
    };
  }
  if (run.timedOut) {
    return {
      credentials: null,
      warnings: [`opencode auth list did not finish within ${context.timeoutMs} ms`],
    };
  }
  if (run.exit?.code !== 0) {
    const detail = failureText(run.stderr.trim(), 300);
    return {
      credentials: null,
      warnings: [`opencode auth list failed (exit ${run.exit?.code}): ${detail}`],
    };
  }
  return { credentials: parseOpencodeAuthList(run.lines), warnings: [] };
}

function noVendorConnectedWarning(credentialCount: number): string {
  if (credentialCount === 0) {
    return "opencode auth list shows no credentials; run `opencode auth login` (free routes may still answer)";
  }
  return `opencode auth list shows ${credentialCount} credential${credentialCount === 1 ? "" : "s"}, but none matches a vendor in the model catalog`;
}

function isReadOnlyVersion(version: string): boolean {
  const [major, minor, patch] = version
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => Number(part));
  if (major !== READ_ONLY_MAJOR || minor === undefined || patch === undefined) return false;
  if (Number.isNaN(minor) || Number.isNaN(patch)) return false;
  const [, minMinor, minPatch] = MIN_READ_ONLY_VERSION;
  return minor !== minMinor ? minor > minMinor : patch >= minPatch;
}
