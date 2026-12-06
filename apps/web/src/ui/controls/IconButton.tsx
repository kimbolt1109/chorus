import type { ComponentPropsWithRef } from "react";

import { Icon, type IconName } from "@/ui/icons/Icon";

import "./Button.css";

export function IconButton({
  label,
  icon,
  variant,
  size,
  type = "button",
  className,
  ...props
}: Omit<ComponentPropsWithRef<"button">, "children"> & {
  label: string;
  icon: IconName;
  variant?: "filled" | "send" | "stop";
  size?: "touch";
}) {
  return (
    <button
      {...props}
      type={type}
      aria-label={label}
      className={[
        "icon-btn",
        variant && "icon-btn--" + variant,
        size && "icon-btn--" + size,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon name={icon} />
    </button>
  );
}
