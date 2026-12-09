import type { TeamRun } from "@chorus/core";

import { useTeamRun } from "@/features/sync/useTeamRun";

/** "3 of 7" once the plan is known, the run's state until then. */
export function TeamRunProgress({ run, label }: { run: TeamRun; label: string }) {
  const { data } = useTeamRun(run.id);
  const total = data?.run.plan?.tasks.length ?? run.plan?.tasks.length ?? data?.tasks.length ?? 0;
  const merged = data?.tasks.filter((task) => task.status === "merged").length;

  if (merged === undefined || total === 0) {
    return <span className="nav-item__meta">{label}</span>;
  }
  return (
    <span className="nav-item__meta">
      <span className="sr-only">{label}, </span>
      <span>{merged + " of " + total}</span>
      <span className="sr-only"> merged</span>
    </span>
  );
}
