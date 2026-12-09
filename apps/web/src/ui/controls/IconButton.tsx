import type { ComponentPropsWithRef } from "react";

import { Icon, type IconName } from "@/ui/icons/Icon";

import "./Button.css";

export function IconButton({
  label,
  icon,
  variant,
  type = "button",
  className,
  ...props
}: Omit<ComponentPropsWithRef<"button">, "children"> & {
  label: string;
  icon: IconName;
  variant?: "filled" | "send" | "stop";
}) {
  return (
    <button
      {...props}
      type={type}
      aria-label={label}
      className={["icon-btn", variant && "icon-btn--" + variant, className]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon name={icon} />
    </button>
  );
}
