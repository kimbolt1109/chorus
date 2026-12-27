import type { ReactNode } from "react";

import { RailIcon } from "./RailIcon";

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
        <span className="side-label__count">{count}</span>
        <span className="side-label__chevron" data-open={open || undefined}>
          <RailIcon name="chevron" small />
        </span>
      </button>
      <div id={controlsId} hidden={!open}>
        {open && children}
      </div>
    </>
  );
}
