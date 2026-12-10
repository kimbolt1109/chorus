import {
  dotSpriteForProfile,
  OrchestrationTopologySnapshotSchema,
  type CompletedHandoff,
  type LayerStatus,
  type OrchestrationTopologySnapshot,
  type ProviderEntry,
  type TeamTaskStatus,
  type TypedHandoff,
} from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";

const ACTIVE_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "ready",
  "running",
  "awaiting_judge",
  "judging",
  "awaiting_review",
  "in_review",
  "reviewed",
  "passed",
  "merging",
]);

/** Builds a validated live 4-layer topology snapshot from provider status and active work. */
export function buildTopologySnapshot(
  store: StoreReader,
  entries: readonly ProviderEntry[],
  activeHandoffs: readonly TypedHandoff[],
  recentHandoffs: readonly CompletedHandoff[] = [],
): OrchestrationTopologySnapshot {
  const activeRuns = store.listTeamRuns({ activeOnly: true });
  const activeWorkflows = store.listWorkflowRuns({ activeOnly: true });
  const threads = store.listThreads({ includeArchived: false });

  // The replay provider is a development fixture, not a tool the owner connects.
  const connectedConnectors = entries
    .filter((entry) => entry.profile.kind !== "replay")
    .map((entry) => ({
      profileId: entry.profile.id,
      label: entry.profile.label,
      kind: entry.profile.kind,
      sprite: dotSpriteForProfile(entry.profile).sprite,
      connected: isProviderConnected(entry),
      readOnlyCapable: entry.capabilities.permissionModes.includes("plan"),
    }));
  const connectedCount = connectedConnectors.filter((c) => c.connected).length;

  let activeTasks = 0;
  for (const run of activeRuns) {
    for (const task of store.listTeamTasks(run.id)) {
      if (ACTIVE_TASK_STATUSES.has(task.status)) activeTasks += 1;
    }
  }

  const chiefHandoffs = activeHandoffs.filter(
    (h) => h.fromLayer === "chief" || h.toLayer === "chief",
  ).length;
  const specialistHandoffs = activeHandoffs.filter(
    (h) => h.fromLayer === "specialist" || h.toLayer === "specialist",
  ).length;
  const runtimeHandoffs = activeHandoffs.filter((h) => h.toLayer === "runtime").length;

  const runningThreads = threads.filter(
    (t) => t.status === "starting" || t.status === "running" || t.status === "waiting",
  );
  const worktreeThreads = threads.filter((t) => t.worktree !== null);
  const errorThreads = threads.filter((t) => t.status === "error");

  const layers: LayerStatus[] = [
    {
      layer: "chief",
      label: "Chief of Staff",
      healthy: connectedCount > 0,
      activeCount: activeRuns.length + activeWorkflows.length + chiefHandoffs,
      detail: [
        countOf(activeRuns.length, "team run"),
        countOf(activeWorkflows.length, "workflow"),
        countOf(chiefHandoffs, "handoff"),
      ].join(", "),
    },
    {
      layer: "specialist",
      label: "Specialists",
      healthy: connectedCount > 0,
      activeCount: activeTasks + specialistHandoffs,
      detail: `${countOf(activeTasks, "active task")}, ${countOf(specialistHandoffs, "handoff")}`,
    },
    {
      layer: "runtime",
      label: "Execution Runtime",
      healthy: errorThreads.length === 0,
      activeCount: runningThreads.length + runtimeHandoffs,
      detail: `${countOf(runningThreads.length, "running thread")}, ${countOf(worktreeThreads.length, "worktree")}`,
    },
    {
      layer: "connector",
      label: "CLI / TUI Connectors",
      healthy: connectedCount > 0,
      activeCount: connectedCount,
      detail: `${connectedCount} of ${countOf(connectedConnectors.length, "connector")} ready`,
    },
  ];

  return OrchestrationTopologySnapshotSchema.parse({
    enabled: true,
    layers,
    activeHandoffs,
    recentHandoffs,
    connectedConnectors,
  });
}

function countOf(n: number, noun: string): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

function isProviderConnected(entry: ProviderEntry): boolean {
  if (!entry.profile.enabled) return false;
  if (entry.status !== null && !entry.status.installed) return false;
  if (entry.status !== null && entry.status.signedIn === "no") return false;
  return true;
}
