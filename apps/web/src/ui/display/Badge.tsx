import type { ReactNode } from "react";

import "./Badge.css";

export function Badge({
  children,
  variant,
  mono,
}: {
  children: ReactNode;
  variant?: "accent" | "success" | "warning" | "danger" | "outline";
  mono?: boolean;
}) {
  return (
    <span
      className={["badge", variant && "badge--" + variant, mono && "badge--mono"]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </span>
  );
}
