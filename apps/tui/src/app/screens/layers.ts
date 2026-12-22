import type { ModelScorecardEntry, OrchestrationTopologySnapshot } from "@chorus/core";

import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import type { Screen, ScreenHost } from "./types.js";

interface LayersData {
  readonly topology: OrchestrationTopologySnapshot;
  readonly scorecard: readonly ModelScorecardEntry[];
}

const CONNECTOR = "connector:";
const HANDOFF = "handoff:";
const SCORE = "score:";

function detail(data: LayersData, rowId: string | null): string[] {
  const topology = data.topology;
  if (rowId?.startsWith("layer:")) {
    const layer = topology.layers[Number(rowId.slice(6))];
    if (layer === undefined) return [];
    return [
      layer.label,
      `Healthy: ${layer.healthy ? "yes" : "no"} · ${layer.activeCount} active`,
      layer.detail,
    ];
  }
  if (rowId?.startsWith(CONNECTOR)) {
    const connector = topology.connectedConnectors.find(
      (candidate) => candidate.profileId === rowId.slice(CONNECTOR.length),
    );
    if (connector === undefined) return [];
    return [
      connector.label,
      `Kind ${connector.kind} · connected ${connector.connected ? "yes" : "no"} · read-only ${connector.readOnlyCapable ? "yes" : "no"}`,
    ];
  }
  if (rowId?.startsWith(HANDOFF)) {
    const handoff = topology.activeHandoffs.find(
      (candidate) => candidate.id === rowId.slice(HANDOFF.length),
    );
    if (handoff === undefined) return [];
    return [
      handoff.objective,
      `Created ${handoff.createdAt.slice(0, 16).replace("T", " ")}`,
      "",
      "Context files:",
      ...(handoff.contextFiles.length === 0 ? ["  (none)"] : handoff.contextFiles.slice(0, 8)),
      "",
      "Acceptance checks:",
      ...(handoff.acceptanceChecks.length === 0
        ? ["  (none)"]
        : handoff.acceptanceChecks.slice(0, 8)),
    ];
  }
  if (rowId?.startsWith(SCORE)) {
    const entry = data.scorecard.find(
      (candidate) => `${candidate.profileId}:${candidate.model}` === rowId.slice(SCORE.length),
    );
    if (entry === undefined) return [];
    return [
      entry.model,
      `Tasks ${entry.tasksCompleted} · first pass ${entry.firstPassCount} (${Math.round(entry.firstPassRate * 100)}%)`,
      `Average score ${Math.round(entry.averageScore)} · ${entry.totalTurns} turns`,
    ];
  }
  return [
    `GrokBot ${topology.enabled === true ? "on" : "off"}`,
    `${topology.layers.length} layers · ${topology.connectedConnectors.length} connectors · ${topology.activeHandoffs.length} active handoff(s)`,
    "",
    "j/k select · g toggle GrokBot · r refresh",
  ];
}

export function createLayersScreen(host: ScreenHost): Screen {
  const spec: ListScreenSpec<LayersData> = {
    id: "layers",
    title: "Layers",
    help: "j/k select · g toggle GrokBot · r refresh",

    async load() {
      const [topology, scorecard] = await Promise.all([
        host.client.request("orchestration.topology", {}),
        host.client.request("orchestration.scorecard", {}),
      ]);
      return { topology, scorecard: scorecard.entries };
    },

    sections(_host, data) {
      return [
        {
          title: "Layers",
          rows: data.topology.layers.map((layer, index) => ({
            id: `layer:${index}`,
            label: layer.label,
            meta: `${layer.activeCount} active`,
            badge: layer.healthy ? "ok" : "degraded",
            tone: layer.healthy ? ("ok" as const) : ("warn" as const),
          })),
        },
        {
          title: "Connectors",
          rows: data.topology.connectedConnectors.map((connector) => ({
            id: `${CONNECTOR}${connector.profileId}`,
            label: connector.label,
            meta: connector.kind,
            badge: connector.connected ? "up" : "down",
            tone: connector.connected ? ("accent" as const) : ("muted" as const),
          })),
        },
        {
          title: "Active handoffs",
          rows: data.topology.activeHandoffs.map((handoff) => ({
            id: `${HANDOFF}${handoff.id}`,
            label: handoff.objective,
            meta:
              handoff.contextFiles.length === 0
                ? "no files"
                : `${handoff.contextFiles.length} file(s)`,
            tone: "muted" as const,
          })),
        },
        {
          title: "Scorecard",
          rows: data.scorecard.map((entry) => ({
            id: `${SCORE}${entry.profileId}:${entry.model}`,
            label: entry.model,
            meta: `${entry.tasksCompleted} tasks · ${Math.round(entry.firstPassRate * 100)}% first pass`,
            badge: `${Math.round(entry.averageScore)}`,
            tone: "accent" as const,
          })),
        },
      ];
    },

    detail(_host, data, rowId) {
      return detail(data, rowId);
    },

    actions: [
      {
        key: "g",
        label: "Toggle GrokBot",
        async run(screenHost) {
          const preferences = await screenHost.client.request("preferences.get", {});
          await screenHost.client.request("preferences.update", {
            patch: { grokBotEnabled: !preferences.grokBotEnabled },
          });
          screenHost.toast("success", preferences.grokBotEnabled ? "GrokBot off." : "GrokBot on.");
          return "refresh";
        },
      },
    ],
  };

  return createListScreen(host, spec);
}
