import type { Group, GroupMember, Preferences, ProviderEntry, Seat, Strength } from "@chorus/core";
import { useState } from "react";

import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";

import { GroupCard, type GroupCardActions } from "./GroupCard";
import {
  availableModelChoices,
  duplicateGroup,
  newGroup,
  PRESET_LABELS,
  presetGroup,
  replaceGroup,
  toggleSeat,
  uniqueGroupName,
  withoutGroup,
  type PresetKind,
} from "./groupsModel";
import { ScorecardCard } from "./ScorecardCard";
import { SettingsSection } from "./SettingsSection";

export const GROUPS_DESCRIPTION =
  "A group is a set of models with seats. Council, Fugu and team runs each use one. The default group is used when you do not pick.";

type SaveGroups = (
  changes: Partial<Preferences>,
  failure: string,
  success?: string,
) => Promise<boolean>;

function freshIds() {
  return { groupId: crypto.randomUUID(), memberId: () => crypto.randomUUID() };
}

/**
 * Saved groups from preferences. Every change writes `groups` and `defaultGroupId` together
 * through the same preferences save the other sections use.
 */
export function GroupsSection({
  preferences,
  providers,
  busy,
  sectionRef,
  onSave,
}: {
  preferences: Preferences;
  providers: readonly ProviderEntry[];
  busy: boolean;
  sectionRef?(element: HTMLElement | null): void;
  onSave: SaveGroups;
}) {
  const groups = preferences.groups;
  const defaultId = preferences.defaultGroupId;
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function commit(next: Group[], nextDefault: string | null, failure: string, success?: string) {
    setNotice(null);
    void onSave({ groups: next, defaultGroupId: nextDefault }, failure, success);
  }

  function addPreset(kind: PresetKind) {
    setPresetsOpen(false);
    const name = uniqueGroupName(groups, PRESET_LABELS[kind]);
    const group = presetGroup(kind, availableModelChoices(providers), freshIds(), name);
    if (group === null) {
      setNotice("No model is ready yet. Sign in to a tool first, then add a preset.");
      return;
    }
    commit([...groups, group], defaultId ?? group.id, "Could not add the preset", `${name} added`);
  }

  function addNewGroup() {
    const name = uniqueGroupName(groups, "New group");
    const group = newGroup(availableModelChoices(providers), freshIds(), name);
    if (group === null) {
      setNotice("No model is ready yet. Sign in to a tool first, then create a group.");
      return;
    }
    commit(
      [...groups, group],
      defaultId ?? group.id,
      "Could not create the group",
      `${name} created`,
    );
  }

  const actions: GroupCardActions = {
    rename: (group, name) =>
      commit(
        replaceGroup(groups, { ...group, name }),
        defaultId,
        "Could not rename the group",
        "Group renamed",
      ),
    makeDefault: (group) =>
      commit(
        groups,
        group.id,
        "Could not change the default group",
        `${group.name} is the default`,
      ),
    duplicate: (group) =>
      commit(
        [
          ...groups,
          duplicateGroup(group, freshIds(), uniqueGroupName(groups, `${group.name} copy`)),
        ],
        defaultId,
        "Could not duplicate the group",
      ),
    askDelete: (group) => setConfirmingId(group.id),
    cancelDelete: () => setConfirmingId(null),
    confirmDelete: (group) => {
      setConfirmingId(null);
      commit(
        withoutGroup(groups, group.id),
        defaultId === group.id ? null : defaultId,
        "Could not delete the group",
        `${group.name} deleted`,
      );
    },
    toggleSeat: (group, member, seat: Seat) =>
      saveMember(group, member, (current) => toggleSeat(current, seat)),
    setStrength: (group, member, strength: Strength) =>
      saveMember(group, member, (current) => ({ ...current, strength })),
  };

  function saveMember(
    group: Group,
    member: GroupMember,
    change: (current: GroupMember) => GroupMember,
  ) {
    const nextMembers = group.members.map((current) =>
      current.id === member.id ? change(current) : current,
    );
    commit(
      replaceGroup(groups, { ...group, members: nextMembers }),
      defaultId,
      "Could not save the group",
    );
  }

  const defaultGroup = groups.find((group) => group.id === defaultId);

  return (
    <SettingsSection
      id="groups"
      title="Groups"
      description={GROUPS_DESCRIPTION}
      sectionRef={sectionRef}
      action={
        <>
          <div className="set-menu-anchor">
            <button
              type="button"
              className="set-pill set-pill--button"
              aria-haspopup="menu"
              aria-expanded={presetsOpen}
              disabled={busy}
              onClick={() => setPresetsOpen((open) => !open)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setPresetsOpen(false);
              }}
            >
              Add a preset
              <Icon name="chevron-down" size="sm" />
            </button>
            {presetsOpen && (
              <div className="set-menu" role="menu" aria-label="Presets">
                {(Object.keys(PRESET_LABELS) as PresetKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    className="set-menu__item"
                    onClick={() => addPreset(kind)}
                  >
                    {PRESET_LABELS[kind]}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="set-btn set-btn--primary set-btn--mini"
            disabled={busy}
            onClick={addNewGroup}
          >
            New group
          </button>
        </>
      }
    >
      {notice !== null && (
        <p className="set-muted" role="status">
          {notice}
        </p>
      )}
      {groups.length === 0 ? (
        <EmptyState
          title="No groups yet"
          description="Add a preset or create a group. Council, Fugu and team runs use one."
          icon="team"
        />
      ) : (
        <div className="set-stack">
          {groups.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              isDefault={group.id === defaultId}
              providers={providers}
              busy={busy}
              confirming={confirmingId === group.id}
              actions={actions}
            />
          ))}
        </div>
      )}
      <ScorecardCard providers={providers} defaultGroup={defaultGroup} />
    </SettingsSection>
  );
}
