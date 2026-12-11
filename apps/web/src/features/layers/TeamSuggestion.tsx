import {
  describeGroup,
  recommendGroup,
  type ModelScorecardEntry,
  type ProviderEntry,
} from "@chorus/core";
import { useMemo, useState } from "react";

import { useOpenNewTeamRun } from "@/features/shell/creation/useNewTeamRunOpener";
import { usePreferences } from "@/features/sync/usePreferences";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { countOf } from "./layersModel";
import {
  findSameTeam,
  readinessSentence,
  suggestedRows,
  teamPatch,
  toSavedGroup,
} from "./suggestionModel";

/**
 * The Chief of Staff's suggestion: `recommendGroup` over the connected tools and the scorecard.
 * It lists the seats, says why, says what the team can run, and saves it as the default group.
 */
export function TeamSuggestion({
  providers,
  scorecard,
}: {
  providers: readonly ProviderEntry[];
  /** Null while the scorecard is still being read: the suggestion then ignores past scores. */
  scorecard: readonly ModelScorecardEntry[] | null;
}) {
  const { preferences, ready, updatePreferences } = usePreferences();
  const openNewTeamRun = useOpenNewTeamRun();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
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
  const inUse = group !== null && findSameTeam(preferences.groups, group) !== undefined;

  async function saveTeam() {
    if (group === null || saving) return;
    const saved = toSavedGroup(group, preferences.groups, {
      groupId: crypto.randomUUID(),
      memberId: () => crypto.randomUUID(),
    });
    setSaving(true);
    try {
      await updatePreferences(teamPatch(preferences.groups, saved));
      toast({
        kind: "success",
        title: `${saved.name} saved`,
        message: "It is now your default team.",
      });
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not save the team",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setSaving(false);
    }
  }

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

      {group !== null && (
        <div className="layers-team__foot">
          {inUse ? (
            <span className="layers-chip layers-chip--blue">In use</span>
          ) : (
            <button
              type="button"
              className="layers-btn layers-btn--primary"
              disabled={!ready || saving}
              onClick={() => void saveTeam()}
            >
              Use this team
            </button>
          )}
          {openNewTeamRun !== null && (
            <button type="button" className="layers-btn" onClick={openNewTeamRun}>
              Start a team run
            </button>
          )}
          <span className="layers-sub">
            {inUse
              ? "A saved group already has these models and seats."
              : "Saves it as a group and makes it your default."}
          </span>
        </div>
      )}
    </section>
  );
}
