import {
  dotSpriteForProfile,
  resolveDotSpriteId,
  type AutomationSnapshot,
  type Council,
  type CouncilSeatStatus,
  type DotSpriteId,
  type DotSpriteState,
  type OpenAiChatResponse,
  type OpenAiModelDescriptor,
  type OrchestrationTopologySnapshot,
  type ProviderEntry,
  type ShellSnapshot,
  type TeamSnapshot,
  type Thread,
  type ThreadSnapshot,
  type UsageHistory,
  type UsageSourceId,
  type UsageSummary,
} from "@chorus/core";

import type { ConnectionState, HealthStatus } from "@/client/urielClient.js";

export type TuiTab = "today" | "threads" | "council" | "team" | "connectors" | "usage";

export interface TabDefinition {
  readonly key: "1" | "2" | "3" | "4" | "5" | "6";
  readonly id: TuiTab;
  readonly label: string;
}

export const TUI_TABS: readonly TabDefinition[] = [
  { key: "1", id: "today", label: "Today" },
  { key: "2", id: "threads", label: "Threads" },
  { key: "3", id: "council", label: "Council/Fugu" },
  { key: "4", id: "team", label: "Team" },
  { key: "5", id: "connectors", label: "Connectors" },
  { key: "6", id: "usage", label: "Usage" },
];

export interface CouncilCompletionView {
  readonly prompt: string;
  readonly format: string;
  readonly response: OpenAiChatResponse;
}

export interface TuiState {
  readonly serverUrl: string;
  readonly noColor: boolean;
  readonly connection: ConnectionState;
  readonly health: HealthStatus | null;
  readonly activeTab: TuiTab;
  readonly selectedIndex: number;
  readonly helpOpen: boolean;
  readonly promptMode: boolean;
  readonly promptDraft: string;
  readonly statusMessage: string | null;
  readonly errorMessage: string | null;
  readonly shell: ShellSnapshot;
  readonly threadsById: Readonly<Record<string, ThreadSnapshot>>;
  readonly teamsById: Readonly<Record<string, TeamSnapshot>>;
  readonly automation: AutomationSnapshot | null;
  readonly council: Council | null;
  readonly lastCompletion: CouncilCompletionView | null;
  readonly topology: OrchestrationTopologySnapshot | null;
  readonly usageHistory: UsageHistory | null;
  readonly usageSummary: UsageSummary | null;
  readonly openAiModels: readonly OpenAiModelDescriptor[];
}

export function createInitialTuiState(options: {
  readonly serverUrl: string;
  readonly noColor?: boolean;
  readonly connection?: ConnectionState;
}): TuiState {
  return {
    serverUrl: options.serverUrl,
    noColor: options.noColor ?? false,
    connection: options.connection ?? "disconnected",
    health: null,
    activeTab: "today",
    selectedIndex: 0,
    helpOpen: false,
    promptMode: false,
    promptDraft: "",
    statusMessage: null,
    errorMessage: null,
    shell: {
      projects: [],
      threads: [],
      teamRuns: [],
      providers: [],
    },
    threadsById: {},
    teamsById: {},
    automation: null,
    council: null,
    lastCompletion: null,
    topology: null,
    usageHistory: null,
    usageSummary: null,
    openAiModels: [],
  };
}

/** Maps a usage source id to its Unicode Braille dot sprite id. */
export function spriteForUsageSource(source: UsageSourceId): DotSpriteId {
  switch (source) {
    case "claude_code":
      return "claude";
    case "codex":
      return "codex";
    case "opencode":
      return "opencode";
    case "antigravity":
      return "agy";
  }
}

export function labelForUsageSource(source: UsageSourceId): string {
  switch (source) {
    case "claude_code":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    case "antigravity":
      return "Antigravity";
  }
}

/** Maps a thread profile id to its dot sprite id using configured provider entries when available. */
export function spriteForProfileId(
  profileId: string,
  providers: readonly ProviderEntry[],
): DotSpriteId {
  const entry = providers.find((item) => item.profile.id === profileId);
  if (entry !== undefined) return dotSpriteForProfile(entry.profile).sprite;
  return resolveDotSpriteId(profileId, null, profileId);
}

export function spriteStateForThread(thread: Thread): DotSpriteState {
  switch (thread.status) {
    case "waiting":
      return "needs_you";
    case "running":
    case "starting":
      return "thinking";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

export function spriteStateForCouncilSeat(status: CouncilSeatStatus): DotSpriteState {
  switch (status) {
    case "working":
      return "thinking";
    case "done":
      return "done";
    case "failed":
      return "error";
    default:
      return "idle";
  }
}

export function formatTokensCompact(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function formatUsdCompact(usd: number | null): string {
  if (usd === null) return "n/a";
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}
