import type { ProviderEntry, TeamRun, TeamTask } from "@chorus/core";
import { useEffect, useState } from "react";

import { Badge } from "@/ui/display/Badge";
import { Meter } from "@/ui/display/Meter";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";

import { progress } from "./board";
import {
  formatElapsed,
  gateAnnouncement,
  phases,
  RUN_STATUS_META,
  type PhaseState,
} from "./phaseModel";

/** Run header: status badge, project name, goal, live tabular KPIs, 4-phase stepper, cancel confirmation. */
export function TeamHeader({
  run,
  tasks,
  projectName,
  providers,
  busy,
  onCancel,
}: {
  run: TeamRun;
  tasks: readonly TeamTask[];
  projectName: string;
  providers: readonly ProviderEntry[];
  busy: boolean;
  onCancel(): Promise<boolean>;
}) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const finished =
    run.status === "completed" || run.status === "cancelled" || run.status === "failed";

  useEffect(() => {
    if (finished) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [finished]);

  const meta = RUN_STATUS_META[run.status];
  const stats = progress(tasks);
  const conductorActive = run.status === "planning" || run.status === "integrating";
  const agentsWorking = stats.working + (conductorActive ? 1 : 0);
  const totalAgentSlots = Math.max(stats.total, agentsWorking, 1);
  const elapsed = formatElapsed(run.createdAt, finished ? run.updatedAt : null, now);
  const stepStates = phases(run.status, { run, tasks });
  const announcement = gateAnnouncement(run.status);

  const quotaEntries = providers
    .map((entry) => {
      const topWindow = entry.quota?.windows[0];
      if (!topWindow) return null;
      return { entry, window: topWindow };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .slice(0, 3);

  const planSubtitle =
    run.plan?.summary && run.plan.summary.trim() !== run.goal.trim() ? run.plan.summary : null;

  async function handleConfirmCancel() {
    const ok = await onCancel();
    if (ok) setConfirmCancel(false);
  }

  return (
    <header className="run-head">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div className="run-head__top">
        <span className="mono">{run.id}</span>
        <span>in</span>
        <span className="run-head__project">
          <Icon name="folder" size="sm" />
          <span>{projectName}</span>
        </span>
        <Badge variant={meta.badge}>
          {meta.live ? (
            <span className="eq" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : run.status === "awaiting_plan_approval" ? (
            <Icon name="alert-circle" size="sm" />
          ) : run.status === "awaiting_final_approval" || run.status === "completed" ? (
            <Icon name="circle-check" size="sm" />
          ) : run.status === "failed" ? (
            <Icon name="circle-x" size="sm" />
          ) : null}
          {meta.label}
        </Badge>
        {run.baseBranch && (
          <Badge mono>
            <Icon name="branch" size="sm" />
            {run.baseBranch}
          </Badge>
        )}
        {run.integrationBranch && <Badge mono>{run.integrationBranch}</Badge>}
        <span className="spacer" />
        {!finished && (
          <Button variant="ghost" icon="x" disabled={busy} onClick={() => setConfirmCancel(true)}>
            Cancel run
          </Button>
        )}
      </div>

      <div className="run-head__main">
        <div className="run-head__copy">
          <h2 className="run-title">{run.goal}</h2>
          {planSubtitle && <p className="run-goal">{planSubtitle}</p>}
        </div>

        <div className="metrics" aria-label="Run metrics">
          <div className="metric">
            <div className="metric__label">Elapsed</div>
            <div className="metric__value num">{elapsed}</div>
          </div>
          <div className="metric">
            <div className="metric__label">Merged</div>
            <div className="metric__value num">
              {stats.merged} <small>of {stats.total}</small>
            </div>
          </div>
          <div className="metric">
            <div className="metric__label">Agents working</div>
            <div className="metric__value num">
              {agentsWorking} <small>of {totalAgentSlots}</small>
            </div>
          </div>
          {quotaEntries.length > 0 && (
            <div className="run-quota" role="group" aria-label="Provider quota">
              {quotaEntries.map(({ entry, window: quotaWindow }) => (
                <Meter
                  key={entry.profile.id}
                  label={`${entry.profile.label} ${quotaWindow.label}`}
                  leading={
                    <ProviderBadge
                      {...badgeForProfile(entry.profile)}
                      label={quotaWindow.label}
                      quiet
                    />
                  }
                  value={quotaWindow.usedPercent}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <PhaseStepper phases={stepStates} />

      {confirmCancel && (
        <Dialog
          title="Cancel team run?"
          description="Active workers and pending tasks will be stopped. Cancelled runs cannot be resumed."
          onDismiss={() => {
            if (!busy) setConfirmCancel(false);
          }}
          footer={
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmCancel(false)}>
                Keep running
              </Button>
              <Button
                variant="danger-solid"
                loading={busy}
                loadingLabel="Cancelling…"
                onClick={() => void handleConfirmCancel()}
              >
                Cancel run
              </Button>
            </>
          }
        />
      )}
    </header>
  );
}

/** Four-phase stepper: Plan, Execute, Integrate, Final approval. */
export function PhaseStepper({ phases: items }: { phases: readonly PhaseState[] }) {
  return (
    <nav aria-label="Run phases">
      <ol className="phases">
        {items.map((phase) => {
          const isCurrent = phase.state === "active" || phase.state === "attention";
          return (
            <li
              className="phase"
              data-state={phase.state}
              aria-current={isCurrent ? "step" : undefined}
              key={phase.phase}
            >
              <span className="phase__icon" aria-hidden="true">
                {phase.state === "done" ? (
                  <Icon name="circle-check" size="sm" />
                ) : phase.state === "attention" ? (
                  <Icon name="alert-circle" size="sm" />
                ) : phase.state === "active" ? (
                  <span className="eq">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <span className="phase__ring" />
                )}
              </span>
              <span className="phase__label">{phase.label}</span>
              {phase.sub && <span className="phase__sub num">{phase.sub}</span>}
              <span className="sr-only"> ({phase.srState})</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
