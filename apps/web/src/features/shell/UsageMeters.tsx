import type { ProviderEntry } from "@chorus/core";

import { Meter } from "@/ui/display/Meter";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { quotaReset, relativeAge } from "./activityTime";
import "./UsageMeters.css";

/**
 * Glanceable limits for the providers that report them. Rows that would only say "no data" are
 * left out (the Usage page lists every provider), and with nothing to show the block is omitted.
 */
export function UsageMeters({ providers, now }: { providers: ProviderEntry[]; now: number }) {
  const reporting = providers.flatMap(({ profile, quota }) =>
    quota?.windows.length ? [{ profile, quota }] : [],
  );
  const lastRead = reporting
    .map(({ quota }) => quota.readAt)
    .sort()
    .at(-1);
  const age = lastRead && relativeAge(lastRead, now);

  if (reporting.length === 0) return null;

  return (
    <section className="usage" aria-label="Provider usage">
      <div className="usage__head">
        <span>Usage</span>
        {age && <span className="usage__updated">updated {age} ago</span>}
      </div>
      {reporting.map(({ profile, quota }) => {
        const badge = <ProviderBadge {...badgeForProfile(profile)} quiet />;
        return (
          <div className="usage-row" key={profile.id}>
            {quota.windows.map((window, index) => (
              <Meter
                key={window.id}
                label={profile.label + " " + window.label}
                leading={index === 0 ? badge : <small className="muted">{window.label}</small>}
                value={window.usedPercent}
                windowLabel={index === 0 ? window.label : undefined}
                reset={quotaReset(window.resetsAt, now)}
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}
