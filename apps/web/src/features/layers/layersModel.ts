import type { LayerStatus, OrchestrationLayer, OrchestrationTopologySnapshot } from "@chorus/core";

/** How often the page re-reads the topology while the tab is visible. */
export const TOPOLOGY_POLL_MS = 3_000;

/** Recent handoffs shown before "Show all". */
export const RECENT_VISIBLE = 5;

const LAYER_ORDER: readonly OrchestrationLayer[] = ["chief", "specialist", "runtime", "connector"];

export type LayersMode = "loading" | "off" | "on";

/**
 * What the page shows. The switch is the owner's intent, so once preferences are loaded it wins:
 * a topology that still says "off" right after turning GrokBot on is a stale reading, not an
 * answer, and the page waits for the next one.
 */
export function layersMode(input: {
  ready: boolean;
  grokBotEnabled: boolean;
  topology: OrchestrationTopologySnapshot | null;
}): LayersMode {
  const { ready, grokBotEnabled, topology } = input;
  if (ready && !grokBotEnabled) return "off";
  if (topology === null) return "loading";
  if (topology.enabled === false) return ready ? "loading" : "off";
  return "on";
}

/** The four layers in pipeline order, whatever order the server listed them in. */
export function orderedLayers(layers: readonly LayerStatus[]): LayerStatus[] {
  return [...layers].sort((a, b) => LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer));
}

export function layerNumber(layer: OrchestrationLayer): number {
  return LAYER_ORDER.indexOf(layer) + 1;
}

export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : plural}`;
}
