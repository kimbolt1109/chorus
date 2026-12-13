import {
  describeGroup,
  recommendGroup,
  type ModelScorecardEntry,
  type ProviderEntry,
} from "@chorus/core";
import { useMemo } from "react";

import { useOpenNewTeamRun } from "@/features/shell/creation/useNewTeamRunOpener";
import { setupFromGroup } from "@/features/team-setup/teamSetup";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon } from "@/ui/icons/Icon";

import { countOf } from "./layersModel";
import { readinessSentence, suggestedRows } from "./suggestionModel";

/**
 * The Chief of Staff's suggestion: `recommendGroup` over the connected tools and the scorecard.
 * It lists the seats, says why and what the team can run, and starts a team run with it: the
 * New team run window opens with this team filled in. Nothing is saved.
 */
export function TeamSuggestion({
  providers,
  scorecard,
}: {
  providers: readonly ProviderEntry[];
  /** Null while the scorecard is still being read: the suggestion then ignores past scores. */
  scorecard: readonly ModelScorecardEntry[] | null;
}) {
  const openNewTeamRun = useOpenNewTeamRun();
  const { group, notes } = useMemo(
    () => recommendGroup({ providers, scorecard: scorecard ?? [] }),
    [providers, scorecard],
  );
  const rows = useMemo(
    () => (group === null ? [] : suggestedRows(group, providers)),
    [group, providers],
  );
  const readiness = useMemo(
    () => (group === null ? null : describeGroup(group, providers)),
    [group, providers],
  );
  return (
    <section className="layers-card layers-block" aria-labelledby="layers-team-h">
      <h2 className="layers-block__head" id="layers-team-h">
        Suggest a team
        <span className="layers-block__note">
          {group === null
            ? "Nothing to suggest yet"
            : `${countOf(group.members.length, "model")} from your connected tools`}
        </span>
      </h2>

      {group !== null && (
        <div className="layers-team" role="table" aria-label="Suggested seats">
          <div className="layers-team__row layers-team__row--head" role="row">
            <span role="columnheader">Model</span>
            <span role="columnheader">Seats</span>
            <span role="columnheader">Strength</span>
          </div>
          {rows.map((row) => (
            <div className="layers-team__row" role="row" key={row.key}>
              <div className="layers-board__model" role="cell">
                <DotCharacter sprite={row.sprite} size={24} decorative />
                <div>
                  <div className="layers-name">{row.model}</div>
                  <div className="layers-sub">
                    {row.provider}
                    {row.effort !== null && ` · effort ${row.effort}`}
                  </div>
                </div>
              </div>
              <div className="layers-chips" role="cell">
                {row.seats.map((seat) => (
                  <span
                    key={seat.seat}
                    className={
                      seat.seat === "lead" ? "layers-chip layers-chip--blue" : "layers-chip"
                    }
                  >
                    {seat.label}
                  </span>
                ))}
              </div>
              <span role="cell">
                <span className="layers-chip">{row.strengthLabel}</span>
              </span>
            </div>
          ))}
        </div>
      )}

      {notes.length > 0 && (
        <div className="layers-team__why">
          {group !== null && <h3 className="layers-eyebrow">Why</h3>}
          <ul className="layers-bullets" aria-label="Why this team">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {group !== null && readiness !== null && (
        <p
          className={
            readiness.canRunTeam
              ? "layers-team__ready"
              : "layers-team__ready layers-team__ready--warn"
          }
        >
          <Icon name={readiness.canRunTeam ? "circle-check" : "alert-triangle"} size="sm" />
          <span>{readinessSentence(readiness)}</span>
        </p>
      )}

      {group !== null && openNewTeamRun !== null && (
        <div className="layers-team__foot">
          <button
            type="button"
            className="layers-btn layers-btn--primary"
            onClick={() => openNewTeamRun({ setup: setupFromGroup(group) })}
          >
            Start a team run with this team
          </button>
          <span className="layers-sub">Opens the New team run window with these models.</span>
        </div>
      )}
    </section>
  );
}
