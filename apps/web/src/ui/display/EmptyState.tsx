import type { ReactNode } from "react";

import { Icon, type IconName } from "@/ui/icons/Icon";

import "./EmptyState.css";

export function EmptyState({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description?: string;
  icon?: IconName;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon && (
        <span className="empty__icon">
          <Icon name={icon} size="lg" />
        </span>
      )}
      <h2 className="empty__title">{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
