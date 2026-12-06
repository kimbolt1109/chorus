import { useId, type ComponentPropsWithRef, type ReactNode } from "react";

import { Icon, type IconName } from "@/ui/icons/Icon";

import "./Input.css";

export function Input({
  label,
  help,
  error,
  icon,
  hint,
  mono,
  id,
  className,
  ...props
}: ComponentPropsWithRef<"input"> & {
  label: string;
  help?: string;
  error?: string;
  icon?: IconName;
  hint?: ReactNode;
  mono?: boolean;
}) {
  const generated = useId();
  const fieldId = id ?? generated;
  const helpId = help ? fieldId + "-help" : undefined;
  const errorId = error ? fieldId + "-error" : undefined;
  return (
    <div className="field">
      <label className="field__label" htmlFor={fieldId}>
        {label}
      </label>
      <div className="input-wrap">
        {icon && <Icon name={icon} />}
        <input
          {...props}
          id={fieldId}
          className={[
            "input",
            mono && "input--mono",
            icon && "input--with-icon",
            hint && "input--with-hint",
            className,
          ]
            .filter(Boolean)
            .join(" ")}
          aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={
            [props["aria-describedby"], helpId, errorId].filter(Boolean).join(" ") || undefined
          }
        />
        {hint}
      </div>
      {help && (
        <span className="field__help" id={helpId}>
          {help}
        </span>
      )}
      {error && (
        <span className="field__error" id={errorId}>
          <Icon name="alert-circle" size="sm" />
          {error}
        </span>
      )}
    </div>
  );
}
