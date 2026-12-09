import type { CompletedHandoff, ProviderEntry, TypedHandoff } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon } from "@/ui/icons/Icon";

import { describeAssignee } from "./assignees";
import { HandoffAge, HandoffAssignee, HandoffChips, HandoffRoute } from "./HandoffParts";
import { PATHS_VISIBLE, VIOLATION_LABELS, violationHeadline } from "./handoffLabels";
import { countOf } from "./layersModel";

/**
 * The Chief's message to a specialist: who it went to, on which model, what it asked for and the
 * boundary and checks it set. `live` marks work that is still running.
 */
export function ChiefMessage({
  handoff,
  providers,
  now,
  live = false,
}: {
  handoff: TypedHandoff;
  providers: readonly ProviderEntry[];
  now: number;
  live?: boolean;
}) {
  return (
    <div className="layers-msg">
      <span
        className={live ? "layers-glyph layers-glyph--live" : "layers-glyph"}
        aria-hidden="true"
      >
        <Icon name="team" size="sm" />
      </span>
      <div className="layers-msg__body">
        <div className="layers-msg__head">
          <HandoffRoute handoff={handoff} />
          <HandoffAssignee handoff={handoff} providers={providers} />
        </div>
        <p className="layers-objective">{handoff.objective}</p>
        <HandoffChips handoff={handoff} />
      </div>
      <HandoffAge at={handoff.createdAt} now={now} />
    </div>
  );
}

/** The specialist's reply to a finished handoff: a tick, or the paths it touched outside its boundary. */
export function SpecialistReply({
  entry,
  providers,
  now,
}: {
  entry: CompletedHandoff;
  providers: readonly ProviderEntry[];
  now: number;
}) {
  const clean = entry.violations.length === 0;
  const assignee = describeAssignee(entry.handoff.assignee, providers);
  return (
    <div className="layers-msg layers-msg--reply">
      {assignee === null ? (
        <span className="layers-glyph" aria-hidden="true">
          <Icon name="corner-down-right" size="sm" />
        </span>
      ) : (
        <DotCharacter sprite={assignee.sprite} size={24} decorative />
      )}
      <div className="layers-msg__body">
        <p className={clean ? "layers-reply layers-reply--ok" : "layers-reply layers-reply--warn"}>
          <span
            className={clean ? "layers-glyph layers-glyph--ok" : "layers-glyph layers-glyph--warn"}
            role="img"
            aria-label={clean ? "Clean" : "Boundary warning"}
          >
            <Icon name={clean ? "check" : "alert-triangle"} size="sm" />
          </span>
          {violationHeadline(entry.violations)}
        </p>
        {!clean && <Violations entry={entry} />}
      </div>
      <HandoffAge at={entry.completedAt} now={now} />
    </div>
  );
}

function Violations({ entry }: { entry: CompletedHandoff }) {
  const hidden = entry.violations.length - PATHS_VISIBLE;
  return (
    <ul className="layers-well" aria-label="Paths outside the boundary">
      {entry.violations.slice(0, PATHS_VISIBLE).map((violation) => (
        <li className="layers-path" key={`${violation.reason}:${violation.path}`}>
          <code className="layers-code">{violation.path}</code>
          <span className="layers-sub">{VIOLATION_LABELS[violation.reason]}</span>
        </li>
      ))}
      {hidden > 0 && <li className="layers-sub">{countOf(hidden, "more path")}</li>}
    </ul>
  );
}
