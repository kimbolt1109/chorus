import type { ProviderEntry } from "@chorus/core";

import { Meter } from "@/ui/display/Meter";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { quotaReset, relativeAge } from "./activityTime";

export function UsageMeters({ providers, now }: { providers: ProviderEntry[]; now: number }) {
  const lastRead = providers
    .flatMap(({ quota }) => (quota ? [quota.readAt] : []))
    .sort()
    .at(-1);
  const age = lastRead && relativeAge(lastRead, now);

  return (
    <section className="usage" aria-label="Provider usage">
      <div className="usage__head">
        <span>Usage</span>
        {age && <span className="usage__updated">updated {age} ago</span>}
      </div>
      {providers.map(({ profile, quota }) => {
        const badge = <ProviderBadge {...badgeForProfile(profile)} quiet />;
        if (!quota?.windows.length) {
          return (
            <div className="usage-row__top" key={profile.id}>
              {badge}
              <small className="faint">No quota data</small>
            </div>
          );
        }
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
