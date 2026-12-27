import type { ModelRef, ProviderEntry, TeamRun, TeamTask } from "@chorus/core";
import { useState } from "react";

import { Link } from "@/features/routing/Link";
import { Button } from "@/ui/controls/Button";
import { Select } from "@/ui/controls/Select";
import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";

import { taskActionState, taskStatusLabel } from "./board";
import { taskWait } from "./taskWaits";
import { TaskQuestions } from "./OpenQuestions";
import { TaskCheckNote } from "./TaskCheckNote";
import { VerdictCards } from "./VerdictPanel";

/** Task inspection dialog with server-accurate preconditions and error preservation. */
export function TaskDialog({
  task,
  run,
  providers,
  busy,
  onClose,
  onAssign,
  onRetry,
  onSkip,
}: {
  task: TeamTask;
  run: TeamRun;
  providers: readonly ProviderEntry[];
  busy: boolean;
  onClose(): void;
  onAssign(assignee: ModelRef): Promise<boolean>;
  onRetry(note: string | undefined): Promise<boolean>;
  onSkip(): Promise<boolean>;
}) {
  const [note, setNote] = useState("");
  const [assignee, setAssignee] = useState<ModelRef | null>(task.assignee);
  const actions = taskActionState(run, task);
  const wait = taskWait(task, providers, Date.now());

  async function handleAssign() {
    if (assignee === null || !actions.canAssign) return;
    await onAssign(assignee);
  }

  async function handleRetry() {
    if (!actions.canRetry) return;
    const trimmed = note.trim();
    const ok = await onRetry(trimmed === "" ? undefined : trimmed);
    if (ok) onClose();
  }

  async function handleSkip() {
    if (!actions.canSkip) return;
    const ok = await onSkip();
    if (ok) onClose();
  }

  const allModels = providers.flatMap((entry) =>
    (entry.status?.models ?? []).map((model) => ({
      value: `${entry.profile.id}|${model.id}`,
      label: `${entry.profile.label} · ${model.label || model.id}`,
    })),
  );
  const currentValue = assignee ? `${assignee.profileId}|${assignee.model}` : "";
  const missingCurrent =
    assignee !== null && !allModels.some((item) => item.value === currentValue);

  return (
    <Dialog
      title={task.planned.title}
      description={`${task.planned.id} · ${taskStatusLabel(task.status)}`}
      className="dialog task-dialog"
      onDismiss={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="danger"
            disabled={busy || !actions.canSkip}
            title={actions.skipReason ?? undefined}
            onClick={() => void handleSkip()}
          >
            Skip task
          </Button>
          <Button
            variant="primary"
            icon="refresh"
            disabled={busy || !actions.canRetry}
            title={actions.retryReason ?? undefined}
            onClick={() => void handleRetry()}
          >
            {retryLabel(task)}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="task-dialog__meta">
          <Badge variant="outline">{task.planned.kind}</Badge>
          <Badge>{task.planned.difficulty}</Badge>
          {task.planned.topology !== "solo" && (
            <Badge variant="accent">
              {task.planned.topology === "best_of_n"
                ? `best of ${task.planned.n ?? 2}`
                : task.planned.topology === "pipeline"
                  ? `pipeline · ${task.planned.stages?.length ?? 0} stages`
                  : "debate"}
            </Badge>
          )}
          {task.branch && <Badge mono>{task.branch}</Badge>}
        </div>

        <p className="task__brief">{task.planned.brief}</p>

        {task.activeThreadId !== null && (
          <div className="task-dialog__threads">
            <Link
              className="btn btn--ghost"
              href={`/t/${encodeURIComponent(task.activeThreadId)}`}
              onClick={onClose}
            >
              <Icon name="thread" size="sm" />
              Open agent thread
            </Link>
            {task.workerThreadIds
              .filter((id) => id !== task.activeThreadId)
              .map((id, idx) => (
                <Link
                  key={id}
                  className="btn btn--ghost"
                  href={`/t/${encodeURIComponent(id)}`}
                  onClick={onClose}
                >
                  Worker {idx + 1} thread
                </Link>
              ))}
          </div>
        )}
        <PipelineStages task={task} providers={providers} onOpenThread={onClose} />

        <h4>Acceptance</h4>
        <ul className="task__acceptance">
          {task.planned.acceptance.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>

        {task.planned.dependsOn.length > 0 && (
          <p className="faint">
            Depends on: <span className="mono">{task.planned.dependsOn.join(", ")}</span>
          </p>
        )}

        {wait !== null && (
          <div className="notice">
            <Icon name="clock" />
            <p>{wait}</p>
          </div>
        )}
        {task.escalation && (
          <div className="notice notice--danger" role="alert">
            <Icon name="alert-triangle" />
            <p>{task.escalation}</p>
          </div>
        )}
        {task.result && (
          <div className="stack">
            <h4>Result</h4>
            <p className="task__brief">{task.result.summary}</p>
            {task.result.filesChanged.length > 0 && (
              <p className="faint mono">Files: {task.result.filesChanged.join(", ")}</p>
            )}
          </div>
        )}

        <TaskQuestions task={task} />

        {task.checks !== undefined && <TaskCheckNote checks={task.checks} />}

        {task.verdicts.length > 0 && (
          <div className="stack">
            <h4>Review verdicts</h4>
            <VerdictCards
              verdicts={task.verdicts}
              providers={providers}
              passScore={run.options.passScore}
              singleColumn
            />
          </div>
        )}

        <div className="task-dialog__assign">
          <Select
            label="Assignee"
            disabled={busy || !actions.canAssign}
            value={currentValue}
            onChange={(event) => {
              const [profileId, model] = event.target.value.split("|");
              setAssignee(
                profileId !== undefined && model !== undefined && profileId !== ""
                  ? { profileId, model }
                  : null,
              );
            }}
          >
            <option value="">Unassigned</option>
            {missingCurrent && assignee !== null && (
              <option value={currentValue}>
                {assignee.profileId} · {assignee.model}
              </option>
            )}
            {allModels.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </Select>
          <Button
            disabled={
              busy ||
              !actions.canAssign ||
              sameAssignee(assignee, task.assignee) ||
              assignee === null
            }
            onClick={() => void handleAssign()}
          >
            Assign
          </Button>
        </div>
        {actions.assignReason && <p className="field__help">{actions.assignReason}</p>}

        <div className="field">
          <label className="field__label" htmlFor="retry-note">
            Note for the agent on retry (optional)
          </label>
          <textarea
            id="retry-note"
            className="textarea"
            rows={3}
            disabled={busy || !actions.canRetry}
            placeholder="What should the agent do differently?"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          {actions.retryReason && <span className="field__help">{actions.retryReason}</span>}
          {actions.skipReason && <span className="field__help">{actions.skipReason}</span>}
        </div>
      </div>
    </Dialog>
  );
}

function sameAssignee(a: ModelRef | null, b: ModelRef | null): boolean {
  if (a === null || b === null) return a === b;
  return a.profileId === b.profileId && a.model === b.model;
}

function retryLabel({ parked }: TeamTask): string {
  if (parked === undefined) return "Retry task";
  return parked.canStartAnyway ? "Use it anyway" : "Try now";
}

const EXCERPT_MAX = 140;

function excerpt(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= EXCERPT_MAX ? clean : `${clean.slice(0, EXCERPT_MAX - 3)}...`;
}

/** The `pipeline` task's stages in order, with the status, agent and thread of each one. */
function PipelineStages({
  task,
  providers,
  onOpenThread,
}: {
  task: TeamTask;
  providers: readonly ProviderEntry[];
  onOpenThread(): void;
}) {
  const stages = task.planned.stages ?? [];
  if (task.planned.topology !== "pipeline" || stages.length === 0) return null;
  const completed = task.pipeline?.completedStages ?? [];
  const currentIndex = task.pipeline?.currentStageIndex ?? completed.length;

  return (
    <div className="stack">
      <h4 id="pipeline-stages-heading">Pipeline stages</h4>
      <ol className="pipeline-stages" aria-labelledby="pipeline-stages-heading">
        {stages.map((stage, stageIndex) => {
          const record = completed.find((entry) => entry.stageId === stage.id);
          const isRunning =
            task.status === "running" && record === undefined && currentIndex === stageIndex;
          const state = record !== undefined ? "Done" : isRunning ? "Running" : "Pending";
          const assignee = record?.assignee ?? (isRunning ? task.assignee : null);
          const provider =
            assignee === null
              ? undefined
              : providers.find((entry) => entry.profile.id === assignee.profileId);
          return (
            <li className="pipeline-stage" data-state={state.toLowerCase()} key={stage.id}>
              <div className="pipeline-stage__head">
                <span className="mono">{stageIndex + 1}</span>
                <span>{stage.title}</span>
                <Badge
                  variant={
                    state === "Done" ? "success" : state === "Running" ? "accent" : "outline"
                  }
                >
                  {state}
                </Badge>
                {provider && (
                  <ProviderBadge
                    provider={badgeForProfile(provider.profile).provider}
                    label={provider.profile.label}
                    model={assignee?.model}
                    quiet
                  />
                )}
              </div>
              {record && <p className="faint">{excerpt(record.result.summary)}</p>}
              {record && (
                <Link
                  className="btn btn--ghost"
                  href={`/t/${encodeURIComponent(record.threadId)}`}
                  onClick={onOpenThread}
                >
                  <Icon name="thread" size="sm" />
                  Open stage thread
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
