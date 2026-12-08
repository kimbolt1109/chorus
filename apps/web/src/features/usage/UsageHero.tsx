import type { UsageSummary } from "@chorus/core";

import { formatCount, formatUsd, heroChips, periodLabel } from "./usageModel";

/** The total for the range: tokens, the API-price value when it is known, and the parts. */
export function UsageHero({ summary }: { summary: UsageSummary }) {
  const { totals } = summary;
  const tokens = totals.totalTokens > 0 ? formatCount(totals.totalTokens) : null;
  const value = totals.valueUsd !== null && totals.valueUsd > 0 ? formatUsd(totals.valueUsd) : null;
  const chips = heroChips(summary);
  return (
    <section className="usage-hero" aria-label="Everything on this PC">
      <div className="usage-eyebrow">Everything on this PC, {periodLabel(summary.range)}</div>
      {tokens === null ? (
        <p className="usage-empty">No usage recorded in this range.</p>
      ) : (
        <div className="usage-hero__row">
          <div className="usage-bignum">
            {tokens} <span className="usage-bignum__unit">tokens</span>
          </div>
          {value !== null && (
            <div className="usage-bignum">
              {value} <span className="usage-bignum__unit">at API prices</span>
            </div>
          )}
        </div>
      )}
      {chips.length > 0 && (
        <div className="usage-hero__parts">
          {chips.map((chip) => (
            <span
              key={chip.id}
              className={chip.tone === "blue" ? "usage-chip usage-chip--blue" : "usage-chip"}
            >
              {chip.text}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
