import { useId, type ReactNode } from "react";
import type { ModelRef, ProviderEntry } from "@chorus/core";

import { Voice } from "@/features/shell/Voice";
import { modelDisplayName } from "@/features/thread/composerMenus";
import { Icon } from "@/ui/icons/Icon";

import { ModelPicker } from "./ModelPicker";
import "@/ui/controls/Input.css";
import "@/ui/controls/Button.css";

function refFrom(
  profileId: string,
  model: { model: string; effort?: ModelRef["effort"] },
): ModelRef {
  return model.effort === undefined
    ? { profileId, model: model.model }
    : { profileId, model: model.model, effort: model.effort };
}

/** A model chosen in a form: a field-style button that opens the full, searchable model picker. */
export function ModelField({
  label,
  hideLabel = false,
  value,
  providers,
  profileIds,
  help,
  issue,
  placeholder = "Choose a model",
  onChange,
}: {
  label: string;
  hideLabel?: boolean;
  value: ModelRef | null;
  providers: readonly ProviderEntry[];
  /** Offer only these tools' models. */
  profileIds?: readonly string[];
  help?: ReactNode;
  /** Why the chosen model cannot take part; drawn as the field's error. */
  issue?: string | null;
  placeholder?: string;
  onChange(ref: ModelRef): void;
}) {
  const labelId = useId();
  const valueId = useId();
  const entry =
    value === null ? undefined : providers.find(({ profile }) => profile.id === value.profileId);

  return (
    <div className="field">
      <span className={hideLabel ? "sr-only" : "field__label"} id={labelId}>
        {label}
      </span>
      <ModelPicker
        className="model-picker--block"
        providers={providers}
        profileIds={profileIds}
        value={
          value === null
            ? null
            : { profileId: value.profileId, model: { model: value.model, effort: value.effort } }
        }
        onSelect={(profileId, model) => onChange(refFrom(profileId, model))}
        trigger={(triggerProps) => (
          <div className="select-wrap">
            <button
              {...triggerProps}
              type="button"
              className="select model-picker__field"
              aria-labelledby={`${labelId} ${valueId}`}
              aria-invalid={issue ? true : undefined}
            >
              {entry !== undefined && <Voice profile={entry.profile} size={18} />}
              <span id={valueId} className="truncate">
                {value === null ? placeholder : modelDisplayName(entry, value.model)}
              </span>
              {value?.effort !== undefined && (
                <span className="model-picker__effort-tag">{value.effort}</span>
              )}
            </button>
            <Icon name="chevron-down" size="sm" />
          </div>
        )}
      />
      {help && !issue && <span className="field__help">{help}</span>}
      {issue && (
        <span className="field__error">
          <Icon name="alert-circle" size="sm" />
          {issue}
        </span>
      )}
    </div>
  );
}

/** A button that opens the model picker and hands over the model chosen, for "Add …" actions. */
export function AddModelButton({
  label,
  providers,
  profileIds,
  onAdd,
}: {
  label: string;
  providers: readonly ProviderEntry[];
  profileIds?: readonly string[];
  onAdd(ref: ModelRef): void;
}) {
  return (
    <ModelPicker
      providers={providers}
      profileIds={profileIds}
      value={null}
      onSelect={(profileId, model) => onAdd(refFrom(profileId, model))}
      trigger={(triggerProps) => (
        <button {...triggerProps} type="button" className="btn btn--ghost btn--mini">
          <span className="btn__icon">
            <Icon name="plus" />
          </span>
          {label}
        </button>
      )}
    />
  );
}
