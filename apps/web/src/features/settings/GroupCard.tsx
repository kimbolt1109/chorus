import {
  describeGroup,
  dotSpriteForProfile,
  type DotSpriteId,
  type Group,
  type GroupMember,
  type ProviderEntry,
  type Seat,
  type Strength,
} from "@chorus/core";
import { useState } from "react";

import { Icon } from "@/ui/icons/Icon";

import {
  groupRulesSentence,
  memberAvailability,
  SEAT_LABELS,
  SEATS,
  STRENGTH_LABELS,
  STRENGTHS,
} from "./groupsModel";
import { VoiceMark } from "./VoiceMark";

export interface GroupCardActions {
  rename(group: Group, name: string): void;
  makeDefault(group: Group): void;
  duplicate(group: Group): void;
  askDelete(group: Group): void;
  cancelDelete(): void;
  confirmDelete(group: Group): void;
  toggleSeat(group: Group, member: GroupMember, seat: Seat): void;
  setStrength(group: Group, member: GroupMember, strength: Strength): void;
}

/** One saved group: its readiness, the rules in plain words, and its members with seats. */
export function GroupCard({
  group,
  isDefault,
  providers,
  busy,
  confirming,
  actions,
}: {
  group: Group;
  isDefault: boolean;
  providers: readonly ProviderEntry[];
  busy: boolean;
  confirming: boolean;
  actions: GroupCardActions;
}) {
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(group.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const readiness = describeGroup(group, providers);
  const headingId = `group-${group.id}-h`;
  const cutoff = group.policy.usageCutoffPercent;
  const unready = unreadyReasons([
    ["Team", readiness.canRunTeam, readiness.teamReason],
    ["Council", readiness.canRunCouncil, readiness.councilReason],
    ["Fugu", readiness.canRunFugu, readiness.fuguReason],
  ]);

  function saveName() {
    const trimmed = nameDraft.trim();
    if (trimmed === "") {
      setNameError("Enter a name for this group.");
      return;
    }
    setRenaming(false);
    setNameError(null);
    if (trimmed !== group.name) actions.rename(group, trimmed);
  }

  return (
    <section className="set-card set-group" aria-labelledby={headingId}>
      <header className="set-group__head">
        {renaming ? (
          <form
            className="set-group__rename"
            onSubmit={(event) => {
              event.preventDefault();
              saveName();
            }}
          >
            <input
              className="set-input"
              aria-label="Group name"
              aria-invalid={nameError !== null}
              value={nameDraft}
              onChange={(event) => {
                setNameDraft(event.target.value);
                if (nameError) setNameError(null);
              }}
            />
            <button type="submit" className="set-btn set-btn--primary set-btn--mini">
              Save name
            </button>
            <button
              type="button"
              className="set-btn set-btn--quiet set-btn--mini"
              onClick={() => {
                setRenaming(false);
                setNameDraft(group.name);
                setNameError(null);
              }}
            >
              Cancel
            </button>
            {nameError !== null && (
              <span className="set-form-error" role="alert">
                {nameError}
              </span>
            )}
          </form>
        ) : (
          <h3 className="set-group__title" id={headingId}>
            {group.name}
          </h3>
        )}
        {isDefault && <span className="set-chip set-chip--blue">Default</span>}
        {readiness.canRunTeam && <span className="set-chip set-chip--ok">Team ready</span>}
        {readiness.canRunCouncil && <span className="set-chip set-chip--ok">Council ready</span>}
        {readiness.canRunFugu && <span className="set-chip set-chip--ok">Fugu ready</span>}
        <span className="set-spacer" />
        {!isDefault && (
          <button
            type="button"
            className="set-btn set-btn--quiet set-btn--mini"
            disabled={busy}
            onClick={() => actions.makeDefault(group)}
          >
            Make default
          </button>
        )}
        <button
          type="button"
          className="set-btn set-btn--quiet set-btn--mini"
          disabled={busy || renaming}
          onClick={() => {
            setNameDraft(group.name);
            setRenaming(true);
          }}
        >
          Edit
        </button>
        <button
          type="button"
          className="set-icon-btn"
          aria-label={`Duplicate ${group.name}`}
          title="Duplicate"
          disabled={busy}
          onClick={() => actions.duplicate(group)}
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="set-icon-btn"
          aria-label={`Delete ${group.name}`}
          title="Delete"
          disabled={busy}
          onClick={() => actions.askDelete(group)}
        >
          <Icon name="trash" />
        </button>
      </header>

      {confirming && (
        <div className="set-backend__confirm" role="group" aria-label={`Delete ${group.name}?`}>
          <span>Delete {group.name}? Its members and rules are removed.</span>
          <div className="set-backend__test-actions">
            <button type="button" className="set-btn set-btn--quiet" onClick={actions.cancelDelete}>
              Cancel
            </button>
            <button
              type="button"
              className="set-btn set-btn--danger"
              disabled={busy}
              onClick={() => actions.confirmDelete(group)}
            >
              Delete
            </button>
          </div>
        </div>
      )}

      <p className="set-group__rules">{groupRulesSentence(group.policy)}</p>

      {unready.map((entry) => (
        <div className="set-callout" key={entry.modes.join()}>
          <Icon name="alert-triangle" size="sm" />
          <span>{unreadySentence(entry)}</span>
        </div>
      ))}

      <div>
        {group.members.map((member) => (
          <MemberRow
            key={member.id}
            group={group}
            member={member}
            providers={providers}
            cutoff={cutoff}
            busy={busy}
            actions={actions}
          />
        ))}
      </div>
    </section>
  );
}

/** "Council and Fugu need at least two available voice models." (core reasons start with "Needs"). */
function unreadySentence(entry: { modes: string[]; reason: string }): string {
  const names = entry.modes.join(" and ");
  const verb = entry.modes.length === 1 ? "needs" : "need";
  if (entry.reason.startsWith("Needs "))
    return `${names} ${verb} ${entry.reason.slice("Needs ".length)}`;
  return `${names}: ${entry.reason}`;
}

/** Modes that share one reason are said once: "Council and Fugu need ...". */
function unreadyReasons(
  modes: readonly [string, boolean, string | null][],
): { modes: string[]; reason: string }[] {
  const byReason = new Map<string, string[]>();
  for (const [mode, canRun, reason] of modes) {
    if (canRun || reason === null) continue;
    byReason.set(reason, [...(byReason.get(reason) ?? []), mode]);
  }
  return [...byReason].map(([reason, names]) => ({ modes: names, reason }));
}

function MemberRow({
  group,
  member,
  providers,
  cutoff,
  busy,
  actions,
}: {
  group: Group;
  member: GroupMember;
  providers: readonly ProviderEntry[];
  cutoff: number;
  busy: boolean;
  actions: GroupCardActions;
}) {
  const entry = providers.find((candidate) => candidate.profile.id === member.ref.profileId);
  const sprite: DotSpriteId =
    entry === undefined ? "custom" : dotSpriteForProfile(entry.profile).sprite;
  const modelLabel =
    entry?.status?.models.find((model) => model.id === member.ref.model)?.label ?? member.ref.model;
  const providerLabel = entry?.profile.label ?? member.ref.profileId;
  const unavailable = memberAvailability(member, providers, cutoff);
  const effort = member.ref.effort ? ` · effort ${member.ref.effort}` : "";

  return (
    <div className="set-member">
      <VoiceMark sprite={sprite} />
      <div>
        <div className="set-member__name">
          {modelLabel}
          {unavailable !== null && <span className="set-chip set-chip--warn">{unavailable}</span>}
        </div>
        <div className="set-member__detail">
          {providerLabel}
          {effort}
        </div>
        <div className="set-member__seats" role="group" aria-label="Seats">
          {SEATS.map((seat) => {
            const pressed = member.seats.includes(seat);
            return (
              <button
                key={seat}
                type="button"
                className="set-chip set-chip--toggle"
                aria-pressed={pressed}
                disabled={busy}
                onClick={() => actions.toggleSeat(group, member, seat)}
              >
                {SEAT_LABELS[seat]}
              </button>
            );
          })}
        </div>
      </div>
      <div className="set-pill">
        <select
          aria-label={`Strength for ${modelLabel}`}
          value={member.strength}
          disabled={busy}
          onChange={(event) => actions.setStrength(group, member, event.target.value as Strength)}
        >
          {STRENGTHS.map((strength) => (
            <option key={strength} value={strength}>
              {STRENGTH_LABELS[strength]}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" size="sm" />
      </div>
    </div>
  );
}
