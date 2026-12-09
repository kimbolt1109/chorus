import type { ProviderEntry } from "@chorus/core";

import { Link } from "@/features/routing/Link";

/** A limit fill turns to the warning colour this many points before the owner's cutoff. */
const NEAR_CUTOFF_MARGIN = 10;
const DEFAULT_CUTOFF_PERCENT = 85;

/**
 * One line per subscription limit a provider reports: name, percent, thin bar. Providers that
 * report nothing are left out (the Usage page lists every provider), and with nothing to show the
 * block is omitted. The block opens Usage.
 */
export function RailLimits({
  providers,
  cutoffPercent = DEFAULT_CUTOFF_PERCENT,
}: {
  providers: ProviderEntry[];
  cutoffPercent?: number;
}) {
  const lines = providers.flatMap(({ profile, quota }) =>
    (quota?.windows ?? []).map((window) => ({
      key: profile.id + ":" + window.id,
      label: profile.label + " " + window.label,
      shown: profile.label + " · " + window.label,
      percent: Math.min(100, Math.max(0, Math.round(window.usedPercent))),
    })),
  );
  if (lines.length === 0) return null;
  const near = cutoffPercent - NEAR_CUTOFF_MARGIN;

  return (
    <Link className="rail-limits" href="/usage" aria-label="Subscription limits">
      {lines.map((line) => (
        <span className="rail-limit" key={line.key} data-near={line.percent >= near || undefined}>
          <span className="rail-limit__label">{line.shown}</span>
          <span className="rail-limit__pct">{line.percent}%</span>
          <span
            className="rail-limit__track"
            role="meter"
            aria-label={line.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={line.percent}
          >
            <span className="rail-limit__fill" style={{ width: line.percent + "%" }} />
          </span>
        </span>
      ))}
    </Link>
  );
}
