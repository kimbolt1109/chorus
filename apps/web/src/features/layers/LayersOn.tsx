import type { OrchestrationTopologySnapshot, ProviderEntry } from "@chorus/core";

import { ActiveHandoffs } from "./ActiveHandoffs";
import { ConnectorsCard } from "./ConnectorsCard";
import { LayerCards } from "./LayerCards";
import { LayersScorecard } from "./LayersScorecard";
import { RecentHandoffs } from "./RecentHandoffs";
import { TeamSuggestion } from "./TeamSuggestion";
import { useScorecard } from "./useScorecard";

/**
 * What the page shows while GrokBot is on. The scorecard is read once here and shared: the team
 * suggestion weighs it, and the scorecard block at the foot lists its top models.
 */
export function LayersOn({
  topology,
  providers,
  now,
}: {
  topology: OrchestrationTopologySnapshot;
  providers: readonly ProviderEntry[];
  now: number;
}) {
  const recent = topology.recentHandoffs ?? [];
  const scorecard = useScorecard(recent[0]?.completedAt ?? "");
  return (
    <>
      <LayerCards layers={topology.layers} />
      <ConnectorsCard connectors={topology.connectedConnectors} />
      <TeamSuggestion providers={providers} scorecard={scorecard.entries} />
      <ActiveHandoffs handoffs={topology.activeHandoffs} providers={providers} now={now} />
      <RecentHandoffs handoffs={recent} providers={providers} now={now} />
      <LayersScorecard providers={providers} scorecard={scorecard} />
    </>
  );
}
