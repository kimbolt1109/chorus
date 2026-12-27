import type {
  Failure,
  ModelInfo,
  PermissionMode,
  ProviderCapabilities,
  ProviderGroup,
  ProviderProfile,
  ProviderStatus,
  QuotaWindow,
  UsageSnapshot,
} from "@chorus/core";

import type { SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import type { AgentFacts, ToolCallRecord } from "@/infrastructure/providers/acp/acpMessages.js";
import type { EffortPolicy, SessionConfig } from "@/infrastructure/providers/acp/acpConfig.js";
import {
  genericToolFacts,
  type ToolCallFacts,
} from "@/infrastructure/providers/acp/acpToolCalls.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { readCliVersion, type CliContext } from "@/infrastructure/providers/acp/cliCommand.js";

/** How a Chorus permission mode becomes the CLI's own settings. */
export interface ModeMapping {
  /** Process-level permission setting (agy: the private profile's toolPermission); null if none. */
  level: string | null;
  /** Session-mode ids in order of preference; null leaves the agent's mode alone. */
  sessionModes: string[] | null;
  /**
   * Chorus itself keeps the session read-only: a permission request for any tool that is not a
   * read, a search or a thought is declined without asking the user.
   */
  readOnly?: boolean;
}

export interface LaunchContext {
  profile: ProviderProfile;
  deps: AdapterDeps;
  binary: string;
  mode: ModeMapping;
}

export type LaunchSpec = Pick<SpawnCliOptions, "command" | "args" | "env">;

export interface ProbeResult {
  version: string | null;
  models: ModelInfo[];
  warnings: string[];
  /** What the CLI's own credential list says; absent leaves the status at "unknown". */
  signedIn?: ProviderStatus["signedIn"];
  /** The vendors behind a multi-vendor catalogue; absent for a flat list. */
  groups?: ProviderGroup[];
}

/** The agent's final reply of a turn, for spotting failures it reports as chat text. */
export interface ReplyView {
  text: string;
  stopReason: string;
  toolCallCount: number;
  /** The model the session currently runs. */
  model: string | null;
  /** ISO-8601 now, for turning "resets in 3h" into a time. */
  now: string;
}

export interface ReplyFailure {
  failure: Failure;
  /** A quota window to publish as `quota.updated` when the failure is a usage limit. */
  window?: QuotaWindow;
}

/** The small per-agent surface around the generic ACP core (research section 15, item 9). */
export interface AcpFlavor {
  readonly id: "agy" | "opencode" | "generic";
  readonly clientName: string;
  /** Re-apply the stored model, effort and mode after every new, resume, load and fork. */
  readonly reapplyOnResume: boolean;
  /**
   * Send the model and the mode even when the agent already reports them as current. For an agent
   * whose reported value can be a provisional default (OpenCode before its catalogue has loaded)
   * that it later replaces with its configured default, which may be an unusable route.
   */
  readonly confirmSelection?: boolean;
  /** Exact effort selection also treats a missing effort option as authoritative. */
  readonly effortPolicy?: EffortPolicy;
  /** A `usage_update` marks the end of one model reply. */
  readonly repliesEndWithUsageUpdate: boolean;
  /** Pass HTTP MCP servers even though the agent does not advertise mcpCapabilities.http. */
  readonly acceptsUnadvertisedHttpMcp: boolean;
  /** False when the agent ignores stdio MCP servers given over ACP (agy, research §16.1). */
  readonly supportsStdioMcp: boolean;
  /** Static capabilities, known before any session opens. */
  capabilities(): ProviderCapabilities;
  /** What a session on this agent can honestly do, once `initialize` and the config are known. */
  sessionCapabilities(agent: AgentFacts, config: SessionConfig): ProviderCapabilities;
  findBinary(profile: ProviderProfile, deps: AdapterDeps): string | null;
  /** Null when the CLI does not enforce `mode` natively. */
  mapMode(mode: PermissionMode): ModeMapping | null;
  /**
   * Why this agent, once it has answered `initialize`, cannot be opened in `mapping`'s mode (for
   * example a version too old to hold it read-only); null when it can. The session then fails to
   * start instead of running with weaker limits than the mode promises.
   */
  refuseMode?(agent: AgentFacts, mapping: ModeMapping): string | null;
  launch(context: LaunchContext): LaunchSpec;
  probe(context: CliContext): Promise<ProbeResult>;
  /** Null when the CLI cannot report quota. */
  readQuota(context: CliContext): Promise<UsageSnapshot | null>;
  classifyReply(reply: ReplyView): ReplyFailure | null;
  normalizeToolCall(record: ToolCallRecord): ToolCallFacts;
  /** What the agent's "always" covers for a tool of this kind, when its own label does not say. */
  nameLastingGrant?(kind: string | undefined): string;
  systemPromptMeta(text: string, agent: AgentFacts): Record<string, unknown> | undefined;
}

/** For an agent whose behaviour is fixed per flavor: keep a flag only if the agent still offers it. */
export function limitCapabilities(
  base: ProviderCapabilities,
  agent: AgentFacts,
): ProviderCapabilities {
  return {
    ...base,
    supportsResume: base.supportsResume && (agent.canResume || agent.canLoad),
    supportsFork: base.supportsFork && agent.canFork,
    supportsImages: base.supportsImages && agent.acceptsImages,
    supportsSystemPromptAppend:
      base.supportsSystemPromptAppend && agent.advertisesSystemPromptAppend,
  };
}

const GENERIC_CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["auto"],
  supportsInterrupt: true,
  supportsResume: false,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: false,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: false,
  supportsMcpInjection: false,
  supportsImages: false,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: false,
};

/** Any ACP agent: nothing is assumed until `initialize` says so. */
export const genericFlavor: AcpFlavor = {
  id: "generic",
  clientName: "chorus",
  reapplyOnResume: true,
  repliesEndWithUsageUpdate: false,
  acceptsUnadvertisedHttpMcp: false,
  supportsStdioMcp: true,
  capabilities: () => GENERIC_CAPABILITIES,
  sessionCapabilities: (agent, config) => ({
    ...GENERIC_CAPABILITIES,
    supportsResume: agent.canResume || agent.canLoad,
    supportsFork: agent.canFork,
    supportsImages: agent.acceptsImages,
    supportsModelSwitch: config.model !== null,
    supportsMcpInjection: agent.advertisesHttpMcp,
  }),
  findBinary: (profile) => profile.binaryPath,
  mapMode: (mode) => (mode === "auto" ? { level: null, sessionModes: null } : null),
  launch: ({ profile, binary, deps }) => ({
    command: binary,
    args: profile.launchArgs !== undefined ? [...profile.launchArgs] : ["acp"],
    env: deps.env,
  }),
  probe: probeVersionOnly,
  readQuota: () => Promise.resolve(null),
  classifyReply: () => null,
  normalizeToolCall: genericToolFacts,
  systemPromptMeta: () => undefined,
};

export async function probeVersionOnly(context: CliContext): Promise<ProbeResult> {
  const version = await readCliVersion(context);
  return { version: version.version, models: [], warnings: version.warnings };
}
