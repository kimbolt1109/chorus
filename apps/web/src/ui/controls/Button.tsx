import type { ComponentPropsWithRef } from "react";

import { Spinner } from "@/ui/display/Spinner";
import { Icon, type IconName } from "@/ui/icons/Icon";

import "./Button.css";

type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-solid";
  size?: "mini" | "chip";
  block?: boolean;
  icon?: IconName;
  loading?: boolean;
  loadingLabel?: string;
};

export function Button({
  variant = "secondary",
  size,
  block,
  icon,
  loading,
  loadingLabel,
  children,
  type = "button",
  className,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={[
        "btn",
        variant !== "secondary" && "btn--" + variant,
        size && "btn--" + size,
        block && "btn--block",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {(icon || loading !== undefined || loadingLabel !== undefined) && (
        <span className="btn__icon">{loading ? <Spinner /> : icon && <Icon name={icon} />}</span>
      )}
      {loadingLabel === undefined ? (
        children
      ) : (
        <span className="btn__label" data-loading={loading || undefined}>
          <span aria-hidden={loading || undefined}>{children}</span>
          <span aria-hidden={!loading || undefined}>{loadingLabel}</span>
        </span>
      )}
    </button>
  );
}
