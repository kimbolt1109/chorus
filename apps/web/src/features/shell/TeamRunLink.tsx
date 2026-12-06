import type { ProviderEntry, TeamRun } from "@chorus/core";

import { Link } from "@/features/routing/Link";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { relativeAge } from "./activityTime";
import { RunningIndicator } from "./ThreadState";

const labels: Record<TeamRun["status"], string> = {
  planning: "Planning",
  awaiting_plan_approval: "Plan needs approval",
  running: "Running",
  integrating: "Integrating",
  awaiting_final_approval: "Ready to merge",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function TeamRunLink({
  run,
  providers,
  current,
  now,
}: {
  run: TeamRun;
  providers: ReadonlyMap<string, ProviderEntry>;
  current: boolean;
  now: number;
}) {
  const { data } = useTeamRun(run.id);
  const currentRun = data?.run ?? run;
  const { status, plan } = currentRun;
  const total = plan?.tasks.length ?? data?.tasks.length ?? 0;
  const merged = data?.tasks.filter((task) => task.status === "merged").length;
  const busy = status === "running" || status === "integrating" || status === "planning";
  const waiting = status === "awaiting_plan_approval" || status === "awaiting_final_approval";
  const progress =
    busy && merged !== undefined && total > 0
      ? merged + " of " + total + " merged"
      : labels[status];
  const members = new Set([
    currentRun.options.conductor.profileId,
    ...(data?.tasks ?? []).flatMap(({ assignee }) => (assignee ? [assignee.profileId] : [])),
  ]);

  return (
    <Link
      className="run-item"
      href={"/team/" + encodeURIComponent(run.id)}
      aria-current={current ? "page" : undefined}
    >
      <span className="run-item__title">{run.goal}</span>
      <span className="run-item__sub">
        {busy && <RunningIndicator label={labels[status]} />}
        {waiting && <Icon className="thread-state--waiting" name="alert-circle" size="sm" />}
        {status === "completed" && (
          <Icon className="run-item__done" name="circle-check" size="sm" />
        )}
        {status === "failed" && <Icon className="thread-state--error" name="circle-x" size="sm" />}
        <span className="truncate">{progress}</span>
        {busy && (
          <span className="markstack">
            {[...members].map((id) => {
              const profile = providers.get(id)?.profile;
              return profile && <ProviderBadge key={id} {...badgeForProfile(profile)} markOnly />;
            })}
          </span>
        )}
        <span className="run-item__meta">
          {waiting && total > 0 ? total + " tasks" : relativeAge(run.createdAt, now)}
        </span>
      </span>
    </Link>
  );
}
