import {
  dotSpriteForProfile,
  type Group,
  type ModelScorecardEntry,
  type ProviderEntry,
} from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { Icon } from "@/ui/icons/Icon";

import { STRENGTH_LABELS, strengthFor } from "./groupsModel";
import { VoiceMark } from "./VoiceMark";

/** The model scorecard: how each model fared on finished team tasks. */
export function ScorecardCard({
  providers,
  defaultGroup,
}: {
  providers: readonly ProviderEntry[];
  defaultGroup: Group | undefined;
}) {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [entries, setEntries] = useState<ModelScorecardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);

  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const result = await client.call("orchestration.scorecard", {});
      if (current !== revision.current) return;
      setEntries(result.entries);
      setError(null);
    } catch (failure) {
      if (current !== revision.current) return;
      setError(failure instanceof Error ? failure.message : "Could not read the scorecard.");
    }
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    void load();
  }, [connection, load]);

  return (
    <section className="set-card set-block" aria-labelledby="set-scorecard-h">
      <h3 className="set-block__head" id="set-scorecard-h">
        Model scorecard
        <span className="set-section-count">From finished team tasks</span>
      </h3>
      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert-circle" />
          <div className="set-retry">
            <p>{error}</p>
            <button
              type="button"
              className="set-btn set-btn--secondary"
              onClick={() => void load()}
            >
              Retry
            </button>
          </div>
        </div>
      )}
      {error === null && entries === null && <p className="set-muted">Loading the scorecard…</p>}
      {entries !== null && entries.length === 0 && (
        <p className="set-muted">No team task has finished yet, so there is nothing to score.</p>
      )}
      {entries !== null && entries.length > 0 && (
        <div className="set-board" role="table" aria-label="Model scorecard">
          <div className="set-board__row set-board__row--head" role="row">
            <span role="columnheader">Model</span>
            <span role="columnheader">Tasks</span>
            <span role="columnheader">First pass</span>
            <span role="columnheader">Avg score</span>
            <span role="columnheader">Turns</span>
            <span role="columnheader">Strength</span>
          </div>
          {entries.map((entry) => {
            const provider = providers.find(
              (candidate) => candidate.profile.id === entry.profileId,
            );
            const modelLabel =
              provider?.status?.models.find((model) => model.id === entry.model)?.label ??
              entry.model;
            const percent = Math.round(entry.firstPassRate * 100);
            const strength = strengthFor(defaultGroup, entry);
            return (
              <div className="set-board__row" role="row" key={`${entry.profileId}/${entry.model}`}>
                <div className="set-board__model" role="cell">
                  <VoiceMark
                    sprite={
                      provider === undefined
                        ? "custom"
                        : dotSpriteForProfile(provider.profile).sprite
                    }
                  />
                  <div>
                    <div className="set-member__name">{modelLabel}</div>
                    <div className="set-member__detail">
                      {provider?.profile.label ?? entry.profileId}
                    </div>
                  </div>
                </div>
                <span className="set-num set-num--soft" role="cell">
                  {entry.tasksCompleted}
                </span>
                <div className="set-board__rate" role="cell">
                  <span className="set-num">{percent}%</span>
                  <div className="set-share__track">
                    <div className="set-share__fill" style={{ width: `${percent}%` }} />
                  </div>
                </div>
                <span className="set-num" role="cell">
                  {entry.averageScore.toFixed(1)}
                </span>
                <span className="set-num set-num--soft" role="cell">
                  {entry.totalTurns}
                </span>
                <span role="cell" className="set-board__strength">
                  {strength === null ? (
                    <span className="set-muted">Not in default</span>
                  ) : (
                    <span className="set-chip">{STRENGTH_LABELS[strength]}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
