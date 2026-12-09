import type { CompletedHandoff, ProviderEntry } from "@chorus/core";
import { useState } from "react";

import { Icon } from "@/ui/icons/Icon";

import { HandoffAge, HandoffAssignee, HandoffChips, HandoffRoute } from "./HandoffParts";
import { PATHS_VISIBLE, VIOLATION_LABELS, violationHeadline } from "./handoffLabels";
import { countOf, RECENT_VISIBLE } from "./layersModel";

/** The latest finished handoffs: a clean tick, or the paths that went outside the boundary. */
export function RecentHandoffs({
  handoffs,
  providers,
  now,
}: {
  handoffs: readonly CompletedHandoff[];
  providers: readonly ProviderEntry[];
  now: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? handoffs : handoffs.slice(0, RECENT_VISIBLE);
  const flagged = handoffs.filter((entry) => entry.violations.length > 0).length;
  return (
    <section className="layers-card layers-block" aria-labelledby="layers-recent-h">
      <h2 className="layers-block__head" id="layers-recent-h">
        Recent handoffs
        <span className="layers-block__note">
          {flagged === 0
            ? "All inside their boundary"
            : `${countOf(flagged, "handoff")} with a warning`}
        </span>
      </h2>
      {handoffs.length === 0 ? (
        <p className="layers-muted">No handoff has finished yet.</p>
      ) : (
        <ul className="layers-list">
          {shown.map((entry) => (
            <li className="layers-row" key={entry.handoff.id}>
              <RecentGlyph clean={entry.violations.length === 0} />
              <div className="layers-row__body">
                <HandoffRoute handoff={entry.handoff} />
                <HandoffAssignee handoff={entry.handoff} providers={providers} />
                <p className="layers-objective">{entry.handoff.objective}</p>
                <HandoffChips handoff={entry.handoff}>
                  <span
                    className={
                      entry.violations.length === 0
                        ? "layers-chip layers-chip--ok"
                        : "layers-chip layers-chip--warn"
                    }
                  >
                    {violationHeadline(entry.violations)}
                  </span>
                </HandoffChips>
                {entry.violations.length > 0 && <Violations entry={entry} />}
              </div>
              <HandoffAge at={entry.completedAt} now={now} />
            </li>
          ))}
        </ul>
      )}
      {handoffs.length > RECENT_VISIBLE && (
        <button
          type="button"
          className="layers-btn layers-btn--quiet"
          aria-expanded={showAll}
          onClick={() => setShowAll((open) => !open)}
        >
          {showAll ? "Show fewer" : `Show all ${handoffs.length}`}
        </button>
      )}
    </section>
  );
}

function RecentGlyph({ clean }: { clean: boolean }) {
  return (
    <span
      className={clean ? "layers-glyph layers-glyph--ok" : "layers-glyph layers-glyph--warn"}
      role="img"
      aria-label={clean ? "Clean" : "Boundary warning"}
    >
      <Icon name={clean ? "check" : "alert-triangle"} size="sm" />
    </span>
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
