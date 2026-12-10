import type {
  Difficulty,
  Effort,
  ModelRef,
  PlannedTask,
  ProviderEntry,
  TeamOptions,
} from "@chorus/core";
import { useState } from "react";

import { ModelPicker } from "@/features/models/ModelPicker";
import { Button } from "@/ui/controls/Button";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { routingQuotaWarnings } from "./settingsModel";

type TierKey = Difficulty | "reviewers" | "judges";

interface TierMeta {
  key: TierKey;
  label: string;
  level?: 1 | 2 | 3 | 4;
}

const TIERS: readonly TierMeta[] = [
  { key: "easy", label: "Easy", level: 1 },
  { key: "medium", label: "Medium", level: 2 },
  { key: "hard", label: "Hard", level: 3 },
  { key: "hardest", label: "Hardest", level: 4 },
  { key: "reviewers", label: "Reviewers" },
  { key: "judges", label: "Judges" },
];

interface ModelChoice {
  key: string;
  profileId: string;
  providerLabel: string;
  model: string;
  efforts: readonly Effort[];
  defaultEffort?: Effort;
}

type TaskKind = PlannedTask["kind"];

const TASK_KINDS: readonly { value: TaskKind; label: string }[] = [
  { value: "implement", label: "Implementation" },
  { value: "research", label: "Research" },
  { value: "test", label: "Testing" },
  { value: "docs", label: "Documentation" },
];

export function RoutingTableEditor({
  defaults,
  providers,
  busy,
  onSave,
}: {
  defaults: TeamOptions | null;
  providers: readonly ProviderEntry[];
  busy: boolean;
  onSave(next: TeamOptions): Promise<boolean>;
}) {
  const [addingTier, setAddingTier] = useState<TierKey | null>(null);
  const [selectedKind, setSelectedKind] = useState<TaskKind | "default">("default");
  const [selectedChoice, setSelectedChoice] = useState("");
  const [selectedEffort, setSelectedEffort] = useState<string>("");

  const modelChoices: ModelChoice[] = providers.flatMap((entry) =>
    (entry.status?.models ?? []).map((model) => ({
      key: `${entry.profile.id}|${model.id}`,
      profileId: entry.profile.id,
      providerLabel: entry.profile.label,
      model: model.id,
      efforts: model.efforts,
      defaultEffort: model.defaultEffort,
    })),
  );

  if (defaults === null) {
    return (
      <div className="notice" role="status">
        <Icon name="info" />
        <p>Initialize team defaults below to edit routing.</p>
      </div>
    );
  }

  const routing = defaults.routing;
  const activeChoice = modelChoices.find((item) => item.key === selectedChoice) ?? modelChoices[0];
  const warnings = routingQuotaWarnings(providers, defaults.usageCutoffPercent);

  function openAdd(tier: TierKey) {
    const first = modelChoices[0];
    setAddingTier(tier);
    setSelectedChoice(first?.key ?? "");
    setSelectedEffort(first?.defaultEffort ?? first?.efforts[0] ?? "");
  }

  function listFor(tier: TierKey): ModelRef[] {
    if (selectedKind === "default" || tier === "reviewers" || tier === "judges") {
      return routing[tier];
    }
    return routing.byKind?.[selectedKind]?.[tier] ?? routing[tier];
  }

  function isInherited(tier: TierKey): boolean {
    return (
      selectedKind !== "default" &&
      tier !== "reviewers" &&
      tier !== "judges" &&
      routing.byKind?.[selectedKind]?.[tier] === undefined
    );
  }

  async function updateTier(tier: TierKey, nextList: ModelRef[]): Promise<boolean> {
    if (defaults === null || nextList.length === 0) return false;
    if (selectedKind !== "default" && tier !== "reviewers" && tier !== "judges") {
      const byKind = {
        ...routing.byKind,
        [selectedKind]: { ...routing.byKind?.[selectedKind], [tier]: nextList },
      };
      return onSave({
        ...defaults,
        routing: { ...routing, byKind },
      });
    }
    return onSave({
      ...defaults,
      routing: {
        ...routing,
        [tier]: nextList,
      },
    });
  }

  function revertTier(tier: TierKey) {
    if (
      defaults === null ||
      selectedKind === "default" ||
      tier === "reviewers" ||
      tier === "judges"
    )
      return;
    const byKind = { ...routing.byKind };
    const kindOverrides = { ...byKind[selectedKind] };
    delete kindOverrides[tier];
    if (Object.keys(kindOverrides).length === 0) delete byKind[selectedKind];
    else byKind[selectedKind] = kindOverrides;
    setAddingTier(null);
    void onSave({ ...defaults, routing: { ...routing, byKind } });
  }

  async function moveChip(tier: TierKey, index: number, delta: -1 | 1) {
    if (defaults === null) return;
    const list = listFor(tier);
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    const current = next[index];
    const other = next[target];
    if (current === undefined || other === undefined) return;
    next[index] = other;
    next[target] = current;
    await updateTier(tier, next);
  }

  async function removeChip(tier: TierKey, index: number) {
    if (defaults === null) return;
    const list = listFor(tier);
    if (list.length <= 1) return;
    await updateTier(
      tier,
      list.filter((_, idx) => idx !== index),
    );
  }

  async function confirmAdd(tier: TierKey) {
    if (defaults === null || activeChoice === undefined) return;
    const effort =
      selectedEffort !== "" && activeChoice.efforts.includes(selectedEffort as Effort)
        ? (selectedEffort as Effort)
        : undefined;
    const ref: ModelRef = {
      profileId: activeChoice.profileId,
      model: activeChoice.model,
      ...(effort !== undefined ? { effort } : {}),
    };
    const ok = await updateTier(tier, [...listFor(tier), ref]);
    if (ok) setAddingTier(null);
  }

  return (
    <div className="set-stack">
      <div className="routes">
        <div className="route-kind">
          <label htmlFor="routing-task-kind">Worker role</label>
          <select
            id="routing-task-kind"
            className="select"
            disabled={busy}
            value={selectedKind}
            onChange={(event) => {
              const kind = TASK_KINDS.find(({ value }) => value === event.target.value);
              setSelectedKind(kind?.value ?? "default");
              setAddingTier(null);
            }}
          >
            <option value="default">Default routing</option>
            {TASK_KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </select>
        </div>
        <div role="table" aria-label="Routing table">
          {TIERS.filter((tier) => selectedKind === "default" || tier.level !== undefined).map(
            (tier) => {
              const list = listFor(tier.key);
              const isAdding = addingTier === tier.key;
              const inherited = isInherited(tier.key);

              return (
                <div className="route" role="row" key={tier.key}>
                  <div className="route__name" role="rowheader">
                    {tier.level !== undefined ? (
                      <span className="level" data-level={tier.level}>
                        <span className="level__bars" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                          <i />
                        </span>
                        <span>{tier.label}</span>
                      </span>
                    ) : (
                      <span className="route__role">
                        <Icon name={tier.key === "reviewers" ? "shield" : "check"} size="sm" />
                        <span>{tier.label}</span>
                      </span>
                    )}
                  </div>

                  <div className="route__chips" role="cell">
                    {list.map((ref, index) => {
                      const provider = providers.find(
                        (entry) => entry.profile.id === ref.profileId,
                      );
                      const chipName = `${ref.model}${ref.effort ? ` ${ref.effort}` : ""}`;
                      const isLastRemaining = list.length <= 1;

                      return (
                        <span
                          className="rchip"
                          key={`${ref.profileId}-${ref.model}-${ref.effort ?? ""}-${index}`}
                        >
                          <span className="rchip__n num">{index + 1}</span>
                          {provider ? (
                            <ProviderBadge
                              provider={badgeForProfile(provider.profile).provider}
                              label={provider.profile.label}
                              markOnly
                            />
                          ) : (
                            <ProviderBadge provider="acp" label={ref.profileId} markOnly />
                          )}
                          <span className="rchip__name mono">{ref.model}</span>
                          {ref.effort && <small>{ref.effort}</small>}

                          <span className="rchip__actions">
                            <button
                              type="button"
                              className="icon-btn rchip__btn"
                              aria-label={`Move ${chipName} earlier in ${tier.label}`}
                              disabled={busy || inherited || index === 0}
                              onClick={() => void moveChip(tier.key, index, -1)}
                            >
                              <Icon name="arrow-left" size="sm" />
                            </button>
                            <button
                              type="button"
                              className="icon-btn rchip__btn"
                              aria-label={`Move ${chipName} later in ${tier.label}`}
                              disabled={busy || inherited || index === list.length - 1}
                              onClick={() => void moveChip(tier.key, index, 1)}
                            >
                              <Icon name="chevron-right" size="sm" />
                            </button>
                            <button
                              type="button"
                              className="icon-btn rchip__btn"
                              aria-label={`Remove ${chipName} from ${tier.label}`}
                              title={
                                isLastRemaining
                                  ? `Keep at least one model in ${tier.label}`
                                  : undefined
                              }
                              disabled={busy || inherited || isLastRemaining}
                              onClick={() => void removeChip(tier.key, index)}
                            >
                              <Icon name="x" size="sm" />
                            </button>
                          </span>
                        </span>
                      );
                    })}

                    {inherited && (
                      <Button
                        variant="ghost"
                        className="route__add"
                        disabled={busy}
                        onClick={() => void updateTier(tier.key, [...list])}
                      >
                        Customize
                      </Button>
                    )}

                    {!isAdding && !inherited && (
                      <Button
                        variant="ghost"
                        icon="plus"
                        className="route__add"
                        disabled={busy || modelChoices.length === 0}
                        title={
                          modelChoices.length === 0
                            ? "Probe a provider first to discover models."
                            : undefined
                        }
                        onClick={() => openAdd(tier.key)}
                      >
                        Add
                      </Button>
                    )}

                    {selectedKind !== "default" && tier.level !== undefined && !inherited && (
                      <Button variant="ghost" disabled={busy} onClick={() => revertTier(tier.key)}>
                        Revert to inherited
                      </Button>
                    )}

                    {isAdding && (
                      <div
                        className="route__picker"
                        role="group"
                        aria-label={`Add model to ${tier.label}`}
                      >
                        <ModelPicker
                          className="model-picker--block"
                          providers={providers}
                          disabled={busy}
                          value={
                            activeChoice === undefined
                              ? null
                              : {
                                  profileId: activeChoice.profileId,
                                  model: {
                                    model: activeChoice.model,
                                    ...(selectedEffort !== "" &&
                                    activeChoice.efforts.includes(selectedEffort as Effort)
                                      ? { effort: selectedEffort as Effort }
                                      : {}),
                                  },
                                }
                          }
                          onSelect={(profileId, selected) => {
                            const nextChoice = modelChoices.find(
                              (item) =>
                                item.profileId === profileId && item.model === selected.model,
                            );
                            setSelectedChoice(nextChoice?.key ?? `${profileId}|${selected.model}`);
                            setSelectedEffort(
                              selected.effort ?? nextChoice?.efforts[0] ?? "",
                            );
                          }}
                          trigger={(triggerProps) => (
                            <div className="select-wrap">
                              <button
                                {...triggerProps}
                                type="button"
                                className="select model-picker__field"
                                aria-label={`Model for ${tier.label}`}
                              >
                                <span className="truncate">
                                  {activeChoice === undefined
                                    ? "Choose a model"
                                    : `${activeChoice.providerLabel} · ${activeChoice.model}`}
                                </span>
                              </button>
                              <Icon name="chevron-down" size="sm" />
                            </div>
                          )}
                        />

                        <Button
                          variant="primary"
                          disabled={busy || activeChoice === undefined}
                          onClick={() => void confirmAdd(tier.key)}
                        >
                          Add model
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setAddingTier(null)}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            },
          )}
        </div>
      </div>

      {warnings.map((warning) => (
        <div className="notice notice--info" role="status" key={warning}>
          <Icon name="info" />
          <p>{warning}</p>
        </div>
      ))}
    </div>
  );
}
