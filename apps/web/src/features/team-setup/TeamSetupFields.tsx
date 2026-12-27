import { useEffect, useId, useState } from "react";
import type { ModelRef, ProviderEntry, Strength } from "@chorus/core";

import { AddModelButton, ModelField } from "@/features/models/ModelField";
import { modelIssue, planModeToolIds, reviewerToolIds } from "@/features/models/modelAvailability";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Switch } from "@/ui/controls/Switch";
import { Icon } from "@/ui/icons/Icon";

import { RULE_LIMITS, type TeamRules, type TeamSetup } from "./teamSetup";
import { reviewWarning } from "./teamSetupReadiness";
import "./TeamSetup.css";

const STRENGTHS: readonly { value: Strength; label: string }[] = [
  { value: "heavy", label: "Heavy" },
  { value: "standard", label: "Standard" },
  { value: "light", label: "Light" },
];

type NumberRule = keyof typeof RULE_LIMITS;

const NUMBER_RULES: readonly { rule: NumberRule; label: string; help: string }[] = [
  { rule: "maxParallel", label: "Tasks at once", help: "Builders working at the same time." },
  { rule: "reviewersPerTask", label: "Reviewers per task", help: "0 skips review." },
  { rule: "maxReviewRounds", label: "Review rounds", help: "Tries before a task comes to you." },
  { rule: "passScore", label: "Pass score", help: "Every reviewer must give at least this." },
  {
    rule: "usageCutoffPercent",
    label: "Usage cutoff",
    help: "Skip a tool once its usage reaches this percent.",
  },
];

/** A whole number in a range: kept as typed, applied once it is valid, put back on leaving. */
function RuleNumber({
  label,
  help,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  help: string;
  value: number;
  min: number;
  max: number;
  onChange(value: number): void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const parsed = Number(draft);
  const valid = /^\d+$/.test(draft.trim()) && parsed >= min && parsed <= max;

  return (
    <Input
      label={label}
      help={valid ? help : undefined}
      error={valid ? undefined : `${min} to ${max}`}
      type="number"
      inputMode="numeric"
      mono
      min={min}
      max={max}
      value={draft}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        const number = Number(next);
        if (/^\d+$/.test(next.trim()) && number >= min && number <= max) onChange(number);
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

/** Who works on one run, and how: the lead, the builders, the reviewers and the run's rules. */
export function TeamSetupFields({
  setup,
  providers,
  onChange,
}: {
  setup: TeamSetup;
  providers: readonly ProviderEntry[];
  onChange(setup: TeamSetup): void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const ids = useId();
  const reviewerTools = reviewerToolIds(providers);
  const warning = reviewWarning(setup, providers);
  const setRules = (patch: Partial<TeamRules>) =>
    onChange({ ...setup, rules: { ...setup.rules, ...patch } });
  const setBuilder = (index: number, patch: { ref?: ModelRef; strength?: Strength }) =>
    onChange({
      ...setup,
      builders: setup.builders.map((builder, at) =>
        at === index ? { ...builder, ...patch } : builder,
      ),
    });

  return (
    <div className="team-setup">
      <ModelField
        label="Lead"
        value={setup.lead}
        providers={providers}
        profileIds={planModeToolIds(providers)}
        help="Plans the work, then judges between attempts."
        issue={setup.lead === null ? null : modelIssue(setup.lead, providers)}
        onChange={(lead) => onChange({ ...setup, lead })}
      />

      <div className="field" role="group" aria-labelledby={`${ids}-builders`}>
        <span className="field__label" id={`${ids}-builders`}>
          Builders
        </span>
        {setup.builders.map((builder, index) => (
          <div className="team-setup__row" key={index}>
            <ModelField
              label={`Builder ${index + 1}`}
              hideLabel
              value={builder.ref}
              providers={providers}
              issue={modelIssue(builder.ref, providers)}
              onChange={(ref) => setBuilder(index, { ref })}
            />
            <div className="team-setup__strength">
              <select
                aria-label={`How hard builder ${index + 1}'s work may be`}
                value={builder.strength}
                onChange={(event) =>
                  setBuilder(index, { strength: event.target.value as Strength })
                }
              >
                {STRENGTHS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size="sm" />
            </div>
            <IconButton
              label={`Remove builder ${index + 1}`}
              icon="x"
              onClick={() =>
                onChange({ ...setup, builders: setup.builders.filter((_, at) => at !== index) })
              }
            />
          </div>
        ))}
        <span className="field__help">
          Choose reasoning effort in the model picker when a model offers it. Light builders get the
          easy tasks first, and heavy ones are kept for the hardest.
        </span>
        <div>
          <AddModelButton
            label="Add builder"
            providers={providers}
            onAdd={(ref) =>
              onChange({ ...setup, builders: [...setup.builders, { ref, strength: "standard" }] })
            }
          />
        </div>
      </div>

      <div className="field" role="group" aria-labelledby={`${ids}-reviewers`}>
        <span className="field__label" id={`${ids}-reviewers`}>
          Reviewers
        </span>
        {setup.reviewers.map((reviewer, index) => (
          <div className="team-setup__row" key={index}>
            <ModelField
              label={`Reviewer ${index + 1}`}
              hideLabel
              value={reviewer}
              providers={providers}
              profileIds={reviewerTools}
              issue={modelIssue(reviewer, providers)}
              onChange={(ref) =>
                onChange({
                  ...setup,
                  reviewers: setup.reviewers.map((current, at) => (at === index ? ref : current)),
                })
              }
            />
            <IconButton
              label={`Remove reviewer ${index + 1}`}
              icon="x"
              onClick={() =>
                onChange({ ...setup, reviewers: setup.reviewers.filter((_, at) => at !== index) })
              }
            />
          </div>
        ))}
        <span className="field__help">
          Check each task without changing files, on a different tool from its builder.
        </span>
        {warning !== null && (
          <p className="team-setup__warning" role="status">
            <Icon name="alert-circle" size="sm" />
            {warning}
          </p>
        )}
        <div>
          <AddModelButton
            label="Add reviewer"
            providers={providers}
            profileIds={reviewerTools}
            onAdd={(ref) => onChange({ ...setup, reviewers: [...setup.reviewers, ref] })}
          />
        </div>
      </div>

      <div>
        <button
          type="button"
          className="btn btn--ghost btn--mini"
          aria-expanded={moreOpen}
          aria-controls={`${ids}-more`}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <span className="btn__icon">
            <Icon name={moreOpen ? "chevron-down" : "chevron-right"} />
          </span>
          More options
        </button>
      </div>
      {moreOpen && (
        <div className="team-setup__more" id={`${ids}-more`}>
          <div className="team-setup__numbers">
            {NUMBER_RULES.filter(
              ({ rule }) => rule !== "usageCutoffPercent" || setup.rules.usageReserve === undefined,
            ).map(({ rule, label, help }) => (
              <RuleNumber
                key={rule}
                label={label}
                help={help}
                value={setup.rules[rule]}
                min={RULE_LIMITS[rule].min}
                max={RULE_LIMITS[rule].max}
                onChange={(value) => setRules({ [rule]: value })}
              />
            ))}
          </div>
          <Switch
            label="Leave some usage for you"
            description="A new task starts only while enough of a tool is left until its limit resets. Off, you set the percent."
            checked={setup.rules.usageReserve !== undefined}
            onChange={(isOn) => setRules({ usageReserve: isOn ? "auto" : undefined })}
          />
          <Switch
            label="Approve the plan first"
            description="Wait for you to approve the plan before builders start."
            checked={setup.rules.requirePlanApproval}
            onChange={(requirePlanApproval) => setRules({ requirePlanApproval })}
          />
          <Switch
            label="Approve the result"
            description="Wait for you before merging or opening a pull request."
            checked={setup.rules.requireFinalApproval}
            onChange={(requireFinalApproval) => setRules({ requireFinalApproval })}
          />
          <Input
            label="Check command"
            help="Checks the work. Empty uses the project's own command."
            mono
            placeholder="pnpm run build && pnpm run test"
            value={setup.rules.checkCommand ?? ""}
            onChange={(event) =>
              setRules({ checkCommand: event.target.value === "" ? null : event.target.value })
            }
          />
          <Switch
            label="Check each task before its review"
            description="Reviewers see the real result and not the builder's word for it. Off, the command runs only on the combined work."
            checked={setup.rules.checkBeforeReview}
            onChange={(checkBeforeReview) => setRules({ checkBeforeReview })}
          />
        </div>
      )}
    </div>
  );
}
