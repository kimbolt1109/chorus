import { useId, type ComponentPropsWithRef } from "react";

import { Icon } from "@/ui/icons/Icon";

import "./Input.css";

export function Select({
  label,
  id,
  className,
  children,
  ...props
}: ComponentPropsWithRef<"select"> & { label: string }) {
  const generated = useId();
  const fieldId = id ?? generated;
  return (
    <div className="field">
      <label className="field__label" htmlFor={fieldId}>
        {label}
      </label>
      <div className="select-wrap">
        <select {...props} className={["select", className].filter(Boolean).join(" ")} id={fieldId}>
          {children}
        </select>
        <Icon name="chevron-down" size="sm" />
      </div>
    </div>
  );
}
