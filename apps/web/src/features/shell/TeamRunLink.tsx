import type { ProviderEntry, TeamRun } from "@chorus/core";

import { Link } from "@/features/routing/Link";
import { Icon } from "@/ui/icons/Icon";

import { relativeAge } from "./activityTime";
import { TeamRunProgress } from "./TeamRunProgress";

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
  const { status, plan } = run;
  const total = plan?.tasks.length ?? 0;
  const busy = status === "running" || status === "integrating" || status === "planning";
  const waiting = status === "awaiting_plan_approval" || status === "awaiting_final_approval";

  return (
    <Link
      className="run-item"
      href={"/team/" + encodeURIComponent(run.id)}
      aria-current={current ? "page" : undefined}
    >
      <span className="run-item__title">{run.goal}</span>
      <span className="run-item__sub">
        {waiting && <Icon className="thread-state--waiting" name="alert-circle" size="sm" />}
        {status === "completed" && (
          <Icon className="run-item__done" name="circle-check" size="sm" />
        )}
        {status === "failed" && <Icon className="thread-state--error" name="circle-x" size="sm" />}
        {busy ? (
          <TeamRunProgress run={run} providers={providers} label={labels[status]} />
        ) : (
          <span className="truncate">{labels[status]}</span>
        )}
        <span className="run-item__meta">
          {waiting && total > 0 ? total + " tasks" : relativeAge(run.createdAt, now)}
        </span>
      </span>
    </Link>
  );
}
