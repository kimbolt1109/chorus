import type { CompletedHandoff, ProviderEntry } from "@chorus/core";
import { useState } from "react";

import { ChiefMessage, SpecialistReply } from "./HandoffThread";
import { countOf, RECENT_VISIBLE } from "./layersModel";

/** The latest finished handoffs, each as the Chief's message and the specialist's reply to it. */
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
            <li className="layers-thread" key={entry.handoff.id}>
              <ChiefMessage handoff={entry.handoff} providers={providers} now={now} />
              <SpecialistReply entry={entry} providers={providers} now={now} />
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
