import type { ComponentPropsWithRef, ReactNode } from "react";

import { Icon } from "@/ui/icons/Icon";

import "./Pill.css";

export function Pill({
  children,
  detail,
  chevron,
  plan,
  tone,
  type = "button",
  className,
  ...props
}: ComponentPropsWithRef<"button"> & {
  detail?: ReactNode;
  chevron?: boolean;
  plan?: boolean;
  tone?: "plan" | "full";
}) {
  const activeTone = tone ?? (plan ? "plan" : undefined);
  return (
    <button
      {...props}
      type={type}
      className={[
        "pill",
        activeTone === "plan" && "pill--plan",
        activeTone === "full" && "pill--full",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
      {detail !== undefined && <span className="pill__sub">{detail}</span>}
      {chevron && <Icon name="chevron-down" size="sm" />}
    </button>
  );
}
