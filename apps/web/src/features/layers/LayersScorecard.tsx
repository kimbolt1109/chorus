import type { ProviderEntry } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { SCORECARD_ROWS, scorecardRows } from "./assignees";
import type { ScorecardReading } from "./useScorecard";

/** The top of the model scorecard, from the reading the page shares with the team suggestion. */
export function LayersScorecard({
  providers,
  scorecard,
}: {
  providers: readonly ProviderEntry[];
  scorecard: ScorecardReading;
}) {
  const { entries, error, reload: load } = scorecard;
  const rows = entries === null ? [] : scorecardRows(entries, providers);

  return (
    <section className="layers-card layers-block" aria-labelledby="layers-scorecard-h">
      <h2 className="layers-block__head" id="layers-scorecard-h">
        Model scorecard
        <span className="layers-block__note">Top {SCORECARD_ROWS}, from finished team tasks</span>
      </h2>
      {error !== null && (
        <div className="layers-callout" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="layers-btn layers-btn--quiet"
            onClick={() => void load()}
          >
            Try again
          </button>
        </div>
      )}
      {error === null && entries === null && (
        <p className="layers-muted" aria-busy="true">
          Loading the scorecard…
        </p>
      )}
      {entries !== null && entries.length === 0 && (
        <p className="layers-muted">No team task has finished yet, so there is nothing to score.</p>
      )}
      {rows.length > 0 && (
        <div className="layers-board" role="table" aria-label="Top models by score">
          <div className="layers-board__row layers-board__row--head" role="row">
            <span role="columnheader">Model</span>
            <span role="columnheader">Tasks</span>
            <span role="columnheader">First pass</span>
            <span role="columnheader">Avg score</span>
          </div>
          {rows.map((row) => (
            <div className="layers-board__row" role="row" key={row.key}>
              <div className="layers-board__model" role="cell">
                <DotCharacter sprite={row.sprite} size={24} decorative />
                <div>
                  <div className="layers-name">{row.model}</div>
                  <div className="layers-sub">{row.provider}</div>
                </div>
              </div>
              <span className="layers-num layers-num--soft" role="cell">
                {row.tasks}
              </span>
              <div className="layers-board__rate" role="cell">
                <span className="layers-num">{row.percent}%</span>
                <div className="layers-track">
                  <div className="layers-fill" style={{ width: `${row.percent}%` }} />
                </div>
              </div>
              <span className="layers-num" role="cell">
                {row.averageScore}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
