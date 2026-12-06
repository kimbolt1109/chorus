import type { ProviderEntry, TeamRun } from "@chorus/core";

import { useTeamRun } from "@/features/sync/useTeamRun";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";

import { RunningIndicator } from "./ThreadState";

export function TeamRunProgress({
  run,
  providers,
  label,
}: {
  run: TeamRun;
  providers: ReadonlyMap<string, ProviderEntry>;
  label: string;
}) {
  const { data } = useTeamRun(run.id);
  const total = data?.run.plan?.tasks.length ?? run.plan?.tasks.length ?? data?.tasks.length ?? 0;
  const merged = data?.tasks.filter((task) => task.status === "merged").length;
  const members = new Set([run.options.conductor.profileId]);
  for (const { assignee } of data?.tasks ?? []) {
    if (assignee) members.add(assignee.profileId);
  }

  return (
    <>
      <RunningIndicator label={label} />
      <span className="truncate">
        {merged !== undefined && total > 0 ? merged + " of " + total + " merged" : label}
      </span>
      <span className="markstack">
        {[...members].map((id) => {
          const profile = providers.get(id)?.profile;
          return profile && <ProviderBadge key={id} {...badgeForProfile(profile)} markOnly />;
        })}
      </span>
    </>
  );
}
