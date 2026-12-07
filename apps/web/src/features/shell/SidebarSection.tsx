import type { ReactNode } from "react";

import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";

/** A collapsible sidebar section: header with a count, then the rows while it is open. */
export function SidebarSection({
  label,
  count,
  open,
  controlsId,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  controlsId: string;
  onToggle(): void;
  children?: ReactNode;
}) {
  return (
    <>
      <button
        className="side-label side-label--toggle"
        type="button"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
      >
        <h2>{label}</h2>
        <Badge>{count}</Badge>
        <Icon name={open ? "chevron-down" : "chevron-right"} size="sm" />
      </button>
      <div id={controlsId} hidden={!open}>
        {children}
      </div>
    </>
  );
}
