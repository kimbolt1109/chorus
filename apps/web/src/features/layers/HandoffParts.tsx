import type { ProviderEntry, TypedHandoff } from "@chorus/core";
import type { ReactNode } from "react";

import { relativeAge } from "@/features/shell/activityTime";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon } from "@/ui/icons/Icon";

import { describeAssignee } from "./assignees";
import { BOUNDARY_LABELS, ROLE_LABELS } from "./handoffLabels";
import { countOf } from "./layersModel";

/** `Chief > Coder`: who handed the work to whom. */
export function HandoffRoute({ handoff }: { handoff: TypedHandoff }) {
  return (
    <span className="layers-route">
      <span>{ROLE_LABELS[handoff.fromRole]}</span>
      <Icon name="chevron-right" size="sm" />
      <span>{ROLE_LABELS[handoff.toRole]}</span>
    </span>
  );
}

/** The model that took the work, or a plain line when none was named. */
export function HandoffAssignee({
  handoff,
  providers,
}: {
  handoff: TypedHandoff;
  providers: readonly ProviderEntry[];
}) {
  const assignee = describeAssignee(handoff.assignee, providers);
  if (assignee === null) return <span className="layers-sub">No model assigned yet</span>;
  return (
    <span className="layers-assignee">
      <DotCharacter sprite={assignee.sprite} size={18} decorative />
      <span className="layers-sub">
        {assignee.model} on {assignee.provider}
      </span>
    </span>
  );
}

/** The boundary mode and the number of checks the work must pass, then any extra chips. */
export function HandoffChips({
  handoff,
  children,
}: {
  handoff: TypedHandoff;
  children?: ReactNode;
}) {
  const checks = handoff.acceptanceChecks.length;
  return (
    <span className="layers-chips">
      <span className="layers-chip layers-chip--blue">
        {BOUNDARY_LABELS[handoff.writeBoundary.mode]}
      </span>
      {checks > 0 && <span className="layers-chip">{countOf(checks, "check")}</span>}
      {children}
    </span>
  );
}

/** `5m ago`, or nothing when the time cannot be read. */
export function HandoffAge({ at, now }: { at: string; now: number }) {
  const age = relativeAge(at, now);
  return age === undefined ? null : <span className="layers-age">{age} ago</span>;
}
