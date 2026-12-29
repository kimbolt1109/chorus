import {
  dotSpriteForProfile,
  needsDeliberateApproval,
  type DotSpriteId,
  type OrchestrationLayer,
  type ProviderEntry,
  type TeamRun,
} from "@chorus/core";

import { threadFolder } from "@/app/launch.js";

import { approvalFacts, type ApprovalFacts } from "./approvalFacts.js";
import { spriteForProfileId, type TuiState } from "./viewState.js";

export type ApprovalItem =
  | {
      readonly kind: "thread_request";
      readonly id: string;
      readonly threadId: string;
      readonly requestId: string;
      readonly title: string;
      readonly detail: string;
      readonly sprite: DotSpriteId;
      /** It leaves the project or the sandbox, so the one key of this screen does not allow it. */
      readonly isDeliberate: boolean;
      readonly facts: ApprovalFacts;
      readonly allowOptionId: string | null;
      readonly denyOptionId: string | null;
    }
  | {
      readonly kind: "waiting_thread";
      readonly id: string;
      readonly threadId: string;
      readonly title: string;
      readonly detail: string;
      readonly sprite: DotSpriteId;
    }
  | {
      readonly kind: "team_plan";
      readonly id: string;
      readonly runId: string;
      readonly title: string;
      readonly detail: string;
      readonly sprite: DotSpriteId;
    }
  | {
      readonly kind: "team_final";
      readonly id: string;
      readonly runId: string;
      readonly title: string;
      readonly detail: string;
      readonly sprite: DotSpriteId;
    }
  | {
      readonly kind: "human_question";
      readonly id: string;
      readonly questionId: string;
      readonly title: string;
      readonly detail: string;
      readonly allowAnswer: string;
      readonly sprite: DotSpriteId;
    };

export interface ConnectorEntry {
  readonly id: string;
  readonly label: string;
  readonly sprite: DotSpriteId;
  readonly command: string | null;
  readonly args: readonly string[];
  readonly installed: boolean;
  readonly signedIn: "yes" | "no" | "unknown";
  readonly enabled: boolean;
  readonly version: string | null;
  readonly detail: string;
}

export interface DerivedLayerRow {
  readonly layer: OrchestrationLayer;
  readonly label: string;
  readonly healthy: boolean;
  readonly activeCount: number;
  readonly detail: string;
}

interface BuiltinConnectorSpec {
  readonly id: string;
  readonly label: string;
  readonly sprite: DotSpriteId;
  readonly command: string | null;
}

const BUILTIN_CONNECTORS: readonly BuiltinConnectorSpec[] = [
  { id: "claude", label: "Claude Code", sprite: "claude", command: "claude" },
  { id: "codex", label: "Codex", sprite: "codex", command: "codex" },
  { id: "agy", label: "Antigravity", sprite: "agy", command: "agy" },
  { id: "opencode", label: "OpenCode", sprite: "opencode", command: "opencode" },
  { id: "qwen", label: "Qwen Code", sprite: "qwen", command: "qwen" },
  { id: "hermes", label: "Hermes", sprite: "hermes", command: "hermes" },
  { id: "custom", label: "Custom TUI", sprite: "tui", command: null },
];

/** Collects open approvals across thread requests, waiting threads, team gates, and human queue. */
export function deriveApprovalItems(state: TuiState): ApprovalItem[] {
  const items: ApprovalItem[] = [];
  const threadsWithRequests = new Set<string>();

  for (const snapshot of Object.values(state.threadsById)) {
    const sprite = spriteForProfileId(snapshot.thread.profileId, state.shell.providers);
    for (const reqState of snapshot.requests) {
      if (reqState.status !== "open") continue;
      threadsWithRequests.add(snapshot.thread.id);
      if (reqState.request.kind === "approval") {
        const allowOpt =
          reqState.request.options.find(
            (opt) => opt.kind === "allow_once" || opt.kind === "allow_always",
          ) ?? null;
        const denyOpt =
          reqState.request.options.find(
            (opt) => opt.kind === "reject_once" || opt.kind === "reject_always",
          ) ?? null;
        const folder = threadFolder(state.shell.projects, snapshot.thread);
        items.push({
          kind: "thread_request",
          id: `req:${snapshot.thread.id}:${reqState.request.id}`,
          threadId: snapshot.thread.id,
          requestId: reqState.request.id,
          title: reqState.request.title,
          detail: reqState.request.detail || snapshot.thread.title || snapshot.thread.id,
          sprite,
          isDeliberate: needsDeliberateApproval(reqState.request, folder),
          facts: approvalFacts(reqState.request, folder),
          allowOptionId: allowOpt?.id ?? null,
          denyOptionId: denyOpt?.id ?? null,
        });
      } else {
        items.push({
          kind: "thread_request",
          id: `req:${snapshot.thread.id}:${reqState.request.id}`,
          threadId: snapshot.thread.id,
          requestId: reqState.request.id,
          title: reqState.request.title,
          detail: snapshot.thread.title || snapshot.thread.id,
          sprite,
          isDeliberate: false,
          facts: { warnings: [], notes: [] },
          allowOptionId: null,
          denyOptionId: null,
        });
      }
    }
  }

  for (const thread of state.shell.threads) {
    if (thread.status !== "waiting" || threadsWithRequests.has(thread.id)) continue;
    items.push({
      kind: "waiting_thread",
      id: `thread:${thread.id}`,
      threadId: thread.id,
      title: thread.title || `Thread ${thread.id}`,
      detail: `${thread.profileId} / ${thread.model.model} is waiting for approval`,
      sprite: spriteForProfileId(thread.profileId, state.shell.providers),
    });
  }

  for (const run of state.shell.teamRuns) {
    const sprite = spriteForProfileId(run.options.conductor.profileId, state.shell.providers);
    if (run.status === "awaiting_plan_approval") {
      items.push({
        kind: "team_plan",
        id: `team-plan:${run.id}`,
        runId: run.id,
        title: `Approve team plan: ${run.goal}`,
        detail: run.plan?.summary ?? "Plan ready for approval",
        sprite,
      });
    } else if (run.status === "awaiting_final_approval") {
      items.push({
        kind: "team_final",
        id: `team-final:${run.id}`,
        runId: run.id,
        title: `Approve team merge: ${run.goal}`,
        detail: run.summary ?? run.integrationBranch ?? "Ready to merge",
        sprite,
      });
    }
  }

  for (const question of state.automation?.questions ?? []) {
    if (question.status !== "open") continue;
    items.push({
      kind: "human_question",
      id: `hq:${question.id}`,
      questionId: question.id,
      title: question.title,
      detail: `${question.workflowName}: ${question.prompt}`,
      allowAnswer: question.choices[0] ?? "Approve",
      sprite: "uriel",
    });
  }

  return items;
}

function connectorFromProvider(entry: ProviderEntry, fallbackCmd: string | null): ConnectorEntry {
  const { sprite } = dotSpriteForProfile(entry.profile);
  const tuiCmd = entry.profile.tuiCommand;
  const command =
    tuiCmd !== undefined && tuiCmd.length > 0
      ? (tuiCmd[0] ?? fallbackCmd)
      : (entry.profile.binaryPath ?? fallbackCmd);
  const args = tuiCmd !== undefined && tuiCmd.length > 1 ? tuiCmd.slice(1) : [];
  const installed = entry.status?.installed ?? false;
  const signedIn = entry.status?.signedIn ?? "unknown";
  const version = entry.status?.version ?? null;
  const detail = !entry.profile.enabled
    ? "Disabled"
    : entry.status === null
      ? "Configured (not probed)"
      : installed
        ? `v${version ?? "?"} · auth:${signedIn}`
        : "Not installed";

  return {
    id: entry.profile.id,
    label: entry.profile.label,
    sprite,
    command,
    args,
    installed,
    signedIn,
    enabled: entry.profile.enabled,
    version,
    detail,
  };
}

/** Builds the unified connector roster combining live server profiles and supported TUIs. */
export function deriveConnectorList(providers: readonly ProviderEntry[]): ConnectorEntry[] {
  const usedProfileIds = new Set<string>();
  const connectors: ConnectorEntry[] = [];

  for (const spec of BUILTIN_CONNECTORS) {
    const match = providers.find((entry) => {
      if (usedProfileIds.has(entry.profile.id)) return false;
      if (spec.id === "custom") return entry.profile.kind === "tui";
      return (
        entry.profile.id === spec.id || dotSpriteForProfile(entry.profile).sprite === spec.sprite
      );
    });
    if (match !== undefined) {
      usedProfileIds.add(match.profile.id);
      connectors.push(connectorFromProvider(match, spec.command));
    } else {
      connectors.push({
        id: spec.id,
        label: spec.label,
        sprite: spec.sprite,
        command: spec.command,
        args: [],
        installed: false,
        signedIn: "unknown",
        enabled: false,
        version: null,
        detail: spec.command === null ? "Set tuiCommand in profile" : `Ready (${spec.command})`,
      });
    }
  }

  for (const entry of providers) {
    if (usedProfileIds.has(entry.profile.id) || entry.profile.kind === "replay") continue;
    connectors.push(connectorFromProvider(entry, null));
  }

  return connectors;
}

/** True once the server reports that the user turned GrokBot off. */
export function isGrokBotOff(state: TuiState): boolean {
  return state.topology?.enabled === false;
}

/**
 * Derives GrokBot 4-layer orchestration statuses from topology or active shell/team state; none
 * while GrokBot is off.
 */
export function deriveTeamLayers(state: TuiState): DerivedLayerRow[] {
  if (isGrokBotOff(state)) return [];
  if (state.topology !== null && state.topology.layers.length > 0) {
    return state.topology.layers;
  }

  const activeRuns = state.shell.teamRuns.filter(
    (run) =>
      run.status === "planning" ||
      run.status === "awaiting_plan_approval" ||
      run.status === "running" ||
      run.status === "integrating" ||
      run.status === "awaiting_final_approval",
  );
  const activeRun: TeamRun | undefined = activeRuns[0] ?? state.shell.teamRuns[0];
  const activeTeamSnap = activeRun !== undefined ? state.teamsById[activeRun.id] : undefined;
  const tasks = activeTeamSnap?.tasks ?? [];
  const runningTasks = tasks.filter(
    (t) =>
      t.status === "running" ||
      t.status === "in_review" ||
      t.status === "judging" ||
      t.status === "merging",
  );
  const worktreeCount = state.shell.threads.filter((t) => t.worktree !== null).length;
  const connectedCount = state.shell.providers.filter(
    (p) => p.profile.enabled && (p.status === null || p.status.installed),
  ).length;

  return [
    {
      layer: "chief",
      label: "Chief",
      healthy: true,
      activeCount: activeRuns.length,
      detail:
        activeRun !== undefined
          ? `${activeRun.status} · ${activeRun.goal}`
          : "No active Chief-of-Staff run",
    },
    {
      layer: "specialist",
      label: "Specialist",
      healthy: !tasks.some((t) => t.status === "failed"),
      activeCount: runningTasks.length,
      detail:
        tasks.length > 0
          ? `${tasks.length} tasks (${runningTasks.length} active)`
          : "Awaiting specialist assignments",
    },
    {
      layer: "runtime",
      label: "Runtime",
      healthy: true,
      activeCount: worktreeCount,
      detail:
        activeRun?.integrationBranch !== null && activeRun?.integrationBranch !== undefined
          ? `Branch ${activeRun.integrationBranch} · ${worktreeCount} worktrees`
          : `${worktreeCount} isolated worktrees`,
    },
    {
      layer: "connector",
      label: "Connector",
      healthy: connectedCount > 0 || state.shell.providers.length === 0,
      activeCount: connectedCount,
      detail: `${connectedCount}/${state.shell.providers.length} connectors online`,
    },
  ];
}

export function activeTabItemCount(state: TuiState): number {
  switch (state.activeTab) {
    case "today":
      return deriveApprovalItems(state).length;
    case "threads":
      return state.shell.threads.length;
    case "council":
      return state.council?.seats.length ?? 0;
    case "team": {
      const firstRun = state.shell.teamRuns[0];
      return firstRun !== undefined ? (state.teamsById[firstRun.id]?.tasks.length ?? 0) : 0;
    }
    case "connectors":
      return deriveConnectorList(state.shell.providers).length;
    case "usage":
      return state.shell.providers.length;
  }
}
