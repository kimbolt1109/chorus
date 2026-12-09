import type { TeamRun } from "@chorus/core";

import { Link } from "@/features/routing/Link";

import { relativeAge } from "./activityTime";
import { TeamRunProgress } from "./TeamRunProgress";
import { GroupVoice } from "./Voice";

export const TEAM_RUN_LABELS: Record<TeamRun["status"], string> = {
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
  current,
  now,
}: {
  run: TeamRun;
  current: boolean;
  now: number;
}) {
  const { status } = run;
  const busy = status === "running" || status === "integrating" || status === "planning";
  const waiting = status === "awaiting_plan_approval" || status === "awaiting_final_approval";
  const label = TEAM_RUN_LABELS[status];

  return (
    <Link
      className="nav-item nav-item--run"
      href={"/team/" + encodeURIComponent(run.id)}
      aria-current={current ? "page" : undefined}
    >
      <GroupVoice icon="team" />
      <span className="nav-item__main" title={run.goal}>
        {run.goal}
      </span>
      <span className="nav-item__tail">
        {waiting && <span className="rail-dot" aria-hidden="true" />}
        {status === "failed" && <span className="rail-dot rail-dot--danger" aria-hidden="true" />}
        {busy ? (
          <TeamRunProgress run={run} label={label} />
        ) : (
          <span className="nav-item__meta">
            <span className="sr-only">{label}</span>
            {!waiting && status !== "failed" && (
              <span aria-hidden="true">{relativeAge(run.createdAt, now)}</span>
            )}
          </span>
        )}
      </span>
    </Link>
  );
}
