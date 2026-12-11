import type { ProviderEntry, TeamOptions } from "@chorus/core";
import { useEffect, useId, useState } from "react";

import { ModelPicker } from "@/features/models/ModelPicker";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Switch } from "@/ui/controls/Switch";
import { Card } from "@/ui/display/Card";
import { Icon } from "@/ui/icons/Icon";

import { validateIntInRange } from "./settingsModel";

interface NumericFieldProps {
  label: string;
  help: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  disabled: boolean;
  onCommit(next: number): void;
}

function NumericSettingInput({
  label,
  help,
  value,
  min,
  max,
  suffix,
  disabled,
  onCommit,
}: NumericFieldProps) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    setDraft(String(value));
    setError(undefined);
  }, [value]);

  function commit() {
    const result = validateIntInRange(draft, min, max, label);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(undefined);
    if (result.value !== value) onCommit(result.value);
  }

  return (
    <Input
      label={label}
      help={help}
      error={error}
      mono
      inputMode="numeric"
      disabled={disabled}
      value={draft}
      hint={suffix ? <span className="input-suffix faint">{suffix}</span> : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        if (error !== undefined) setError(undefined);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** Team run default options with blur-validated numeric fields and Studio Switches. */
export function TeamDefaults({
  defaults,
  providers,
  busy,
  leanTeamAgents,
  onLeanChange,
  onSave,
}: {
  defaults: TeamOptions | null;
  providers: readonly ProviderEntry[];
  busy: boolean;
  leanTeamAgents: boolean;
  onLeanChange(next: boolean): Promise<boolean>;
  onSave(next: TeamOptions): Promise<boolean>;
}) {
  const [checkDraft, setCheckDraft] = useState(defaults?.checkCommand ?? "");
  const conductorLabelId = useId();
  const conductorValueId = useId();

  useEffect(() => {
    setCheckDraft(defaults?.checkCommand ?? "");
  }, [defaults?.checkCommand]);

  const enabledProviders = providers.filter((entry) => entry.profile.enabled);
  const models = enabledProviders.flatMap((entry) =>
    (entry.status?.models ?? []).map((model) => ({
      profileId: entry.profile.id,
      model: model.id,
      label: `${entry.profile.label} · ${model.label || model.id}`,
    })),
  );
  const first = models[0];

  const leanSwitch = (
    <Switch
      label="Lean team agents"
      description="Workers, reviewers and judges on Claude Code start without your hooks, plugins and MCP servers, about 500 MB less each. The Conductor and your own threads keep them."
      checked={leanTeamAgents}
      disabled={busy}
      onChange={(next) => void onLeanChange(next)}
    />
  );

  if (defaults === null) {
    return (
      <Card title="Initialize team defaults">
        <div className="stack">
          <p className="muted">
            Pick a conductor and initial routing models so new team runs start ready to execute.
          </p>
          <div>
            <Button
              variant="primary"
              disabled={first === undefined || busy}
              onClick={() => {
                if (first === undefined) return;
                const ref = { profileId: first.profileId, model: first.model };
                void onSave({
                  conductor: ref,
                  routing: {
                    easy: [ref],
                    medium: [ref],
                    hard: [ref],
                    hardest: [ref],
                    reviewers: [ref],
                    judges: [ref],
                  },
                  maxParallel: 3,
                  reviewersPerTask: 1,
                  maxReviewRounds: 3,
                  passScore: 80,
                  requirePlanApproval: true,
                  requireFinalApproval: true,
                  checkCommand: null,
                  usageCutoffPercent: 90,
                });
              }}
            >
              Initialize team defaults
            </Button>
          </div>
          {first === undefined && (
            <p className="field__help">
              Enable at least one provider above and run Check so Uriel can discover available
              models first.
            </p>
          )}
          {leanSwitch}
        </div>
      </Card>
    );
  }

  const conductorProvider = providers.find(
    (entry) => entry.profile.id === defaults.conductor.profileId,
  );
  const conductorLabel = `${conductorProvider?.profile.label ?? defaults.conductor.profileId} · ${defaults.conductor.model}`;

  function commitCheckCommand() {
    if (defaults === null) return;
    const trimmed = checkDraft.trim();
    const next = trimmed === "" ? null : trimmed;
    if (next === defaults.checkCommand) return;
    void onSave({ ...defaults, checkCommand: next });
  }

  return (
    <Card>
      <div className="team-defaults">
        <div className="form-grid">
          <div className="field">
            <span className="field__label" id={conductorLabelId}>
              Conductor
            </span>
            <ModelPicker
              className="model-picker--block"
              providers={providers}
              disabled={busy}
              value={{
                profileId: defaults.conductor.profileId,
                model: {
                  model: defaults.conductor.model,
                  ...(defaults.conductor.effort === undefined
                    ? {}
                    : { effort: defaults.conductor.effort }),
                },
              }}
              onSelect={(profileId, selected) =>
                void onSave({
                  ...defaults,
                  conductor: { profileId, model: selected.model },
                })
              }
              trigger={(triggerProps) => (
                <div className="select-wrap">
                  <button
                    {...triggerProps}
                    type="button"
                    className="select model-picker__field"
                    aria-labelledby={`${conductorLabelId} ${conductorValueId}`}
                  >
                    <span id={conductorValueId} className="truncate">
                      {conductorLabel}
                    </span>
                  </button>
                  <Icon name="chevron-down" size="sm" />
                </div>
              )}
            />
          </div>

          <NumericSettingInput
            label="Max parallel"
            help="Workers running simultaneously (1 to 8)."
            value={defaults.maxParallel}
            min={1}
            max={8}
            disabled={busy}
            onCommit={(maxParallel) => void onSave({ ...defaults, maxParallel })}
          />

          <NumericSettingInput
            label="Reviewers per task"
            help="Independent reviewers per task (0 to 3)."
            value={defaults.reviewersPerTask}
            min={0}
            max={3}
            disabled={busy}
            onCommit={(reviewersPerTask) => void onSave({ ...defaults, reviewersPerTask })}
          />

          <NumericSettingInput
            label="Max review rounds"
            help="Rounds before escalating to you (1 to 5)."
            value={defaults.maxReviewRounds}
            min={1}
            max={5}
            disabled={busy}
            onCommit={(maxReviewRounds) => void onSave({ ...defaults, maxReviewRounds })}
          />

          <NumericSettingInput
            label="Pass score"
            help="Minimum score every reviewer must reach (0 to 100)."
            value={defaults.passScore}
            min={0}
            max={100}
            disabled={busy}
            onCommit={(passScore) => void onSave({ ...defaults, passScore })}
          />

          <NumericSettingInput
            label="Usage cutoff"
            help="Skip providers whose busiest window reaches this percent (1 to 100)."
            value={defaults.usageCutoffPercent}
            min={1}
            max={100}
            suffix="%"
            disabled={busy}
            onCommit={(usageCutoffPercent) => void onSave({ ...defaults, usageCutoffPercent })}
          />
        </div>

        <div className="team-defaults__switches">
          <Switch
            label="Require plan approval"
            description="Wait for you to approve the plan before workers start."
            checked={defaults.requirePlanApproval}
            disabled={busy}
            onChange={(requirePlanApproval) => void onSave({ ...defaults, requirePlanApproval })}
          />
          <Switch
            label="Require final approval"
            description="Wait for you before merging or opening a pull request."
            checked={defaults.requireFinalApproval}
            disabled={busy}
            onChange={(requireFinalApproval) => void onSave({ ...defaults, requireFinalApproval })}
          />
          {leanSwitch}
        </div>

        <Input
          label="Default integration check command"
          help="Runs on the integration branch. Empty falls back to the project's own command."
          mono
          disabled={busy}
          value={checkDraft}
          placeholder="pnpm run build && pnpm run lint && pnpm run test"
          onChange={(event) => setCheckDraft(event.target.value)}
          onBlur={commitCheckCommand}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitCheckCommand();
            }
          }}
        />
      </div>
    </Card>
  );
}
