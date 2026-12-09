import { useActivityClock } from "@/features/shell/useActivityClock";
import { usePreferences } from "@/features/sync/usePreferences";
import { useShell } from "@/features/sync/useShell";
import { Icon } from "@/ui/icons/Icon";

import { ActiveHandoffs } from "./ActiveHandoffs";
import { ConnectorsCard } from "./ConnectorsCard";
import { GrokBotSwitch } from "./GrokBotSwitch";
import { LayerCards } from "./LayerCards";
import { layersMode } from "./layersModel";
import { LayersOff } from "./LayersOff";
import { LayersScorecard } from "./LayersScorecard";
import { RecentHandoffs } from "./RecentHandoffs";
import { useTopology } from "./useTopology";
import "./Layers.css";

/** `/layers`: GrokBot's four layers, its connectors, handoffs and scorecard, read live. */
export function LayersView() {
  const { topology, error, refresh } = useTopology();
  const { preferences, ready } = usePreferences();
  const { data: shell } = useShell();
  const now = useActivityClock();
  const providers = shell?.providers ?? [];
  const mode = layersMode({ ready, grokBotEnabled: preferences.grokBotEnabled, topology });
  const recent = topology?.recentHandoffs ?? [];

  return (
    <div className="layers-scroll">
      <div className="layers-page">
        <header className="layers-head">
          <div className="layers-head__copy">
            <h1 className="layers-title">Layers</h1>
            <p className="layers-lede">
              How GrokBot splits a team run: who plans, who does the work, where it runs and which
              tools it reaches.
            </p>
          </div>
          <div className="layers-head__switch">
            <GrokBotSwitch id="layers-switch" label="GrokBot" onChanged={() => void refresh()} />
          </div>
        </header>

        {error !== null && (
          <div className="layers-callout" role="alert">
            <Icon name="alert-circle" size="sm" />
            <span>{topology === null ? error : `${error} Showing the last reading.`}</span>
            <button
              type="button"
              className="layers-btn layers-btn--quiet"
              onClick={() => void refresh()}
            >
              Try again
            </button>
          </div>
        )}

        {mode === "off" && <LayersOff onTurnedOn={() => void refresh()} />}

        {mode === "loading" && error === null && (
          <div
            className="skeleton layers-loading"
            aria-busy="true"
            aria-label="Loading the layers"
          />
        )}

        {mode === "on" && topology !== null && (
          <>
            <LayerCards layers={topology.layers} />
            <ConnectorsCard connectors={topology.connectedConnectors} />
            <ActiveHandoffs handoffs={topology.activeHandoffs} providers={providers} now={now} />
            <RecentHandoffs handoffs={recent} providers={providers} now={now} />
            <LayersScorecard providers={providers} refreshKey={recent[0]?.completedAt ?? ""} />
          </>
        )}
      </div>
    </div>
  );
}
