import type { ReactNode } from "react";

import "./Switch.css";

interface SwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  label: ReactNode;
  description?: ReactNode;
  onChange(checked: boolean): void;
}

export function Switch({ id, checked, disabled, label, description, onChange }: SwitchProps) {
  return (
    <label className="switch-row" htmlFor={id} data-disabled={disabled ? "true" : undefined}>
      <span className="switch-row__copy">
        <span className="switch-row__label">{label}</span>
        {description && <span className="switch-row__desc">{description}</span>}
      </span>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className="switch"
        onClick={() => onChange(!checked)}
      >
        <span className="switch__track" aria-hidden="true">
          <span className="switch__thumb" />
        </span>
      </button>
    </label>
  );
}
