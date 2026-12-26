import type { Project, ProviderEntry, WorkflowDefinition, WorkflowRun } from "@chorus/core";
import { useState } from "react";

import { Link } from "@/features/routing/Link";
import { relativeAge } from "@/features/shell/activityTime";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Switch } from "@/ui/controls/Switch";
import { Badge } from "@/ui/display/Badge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { ConfirmActionDialog } from "./ConfirmActionDialog";
import { isRunActive, runStatusTone, stepStatusLabel, whenLabel } from "./automationModel";
import { StepOutput } from "./StepOutput";
import { WorkflowEditorDialog } from "./WorkflowEditorDialog";

type Notify = ReturnType<typeof useToast>;

export function WorkflowsTab({
  workflows,
  runs,
  projects,
  providers,
  client,
  toast,
}: {
  workflows: readonly WorkflowDefinition[];
  runs: readonly WorkflowRun[];
  projects: readonly Project[];
  providers: readonly ProviderEntry[];
  client: RpcClient;
  toast: Notify;
}) {
  const [editing, setEditing] = useState<WorkflowDefinition | "new" | null>(null);
  const [deleting, setDeleting] = useState<WorkflowDefinition | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const now = Date.now();

  async function saveEnabled(workflow: WorkflowDefinition, enabled: boolean): Promise<void> {
    setBusyId(workflow.id);
    try {
      await client.call("workflows.save", { workflow: { ...workflow, enabled } });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not update the workflow",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function runNow(workflow: WorkflowDefinition): Promise<void> {
    setBusyId(workflow.id);
    try {
      const run = await client.call("workflows.start", { workflowId: workflow.id });
      toast({ kind: "success", title: "Workflow started", message: run.id });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not start the workflow",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function copyWebhook(workflow: WorkflowDefinition): Promise<void> {
    const trigger = workflow.triggers.find((entry) => entry.kind === "webhook");
    if (trigger === undefined || trigger.kind !== "webhook") return;
    const url = `${location.origin}/api/hooks/${trigger.token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast({ kind: "success", title: "Webhook URL copied", message: url });
    } catch {
      toast({ kind: "warning", title: "Could not copy the URL", message: url });
    }
  }

  async function resume(run: WorkflowRun): Promise<void> {
    setBusyId(run.id);
    try {
      await client.call("workflows.resume", { runId: run.id });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not resume the run",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(run: WorkflowRun): Promise<void> {
    setBusyId(run.id);
    try {
      await client.call("workflows.cancel", { runId: run.id });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not cancel the run",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="automation__panel">
      <div className="automation__toolbar">
        <div>
          <h2>Workflows</h2>
          <p className="faint">
            A workflow runs its steps in order and stops when a step needs you.
          </p>
        </div>
        <Button icon="plus" variant="primary" onClick={() => setEditing("new")}>
          New workflow
        </Button>
      </div>
      {workflows.length === 0 ? (
        <EmptyState
          title="No workflows yet"
          description="Create a workflow to run commands, agents and approvals in order."
          icon="play"
        >
          <Button icon="plus" onClick={() => setEditing("new")}>
            New workflow
          </Button>
        </EmptyState>
      ) : (
        <div className="automation__list">
          {workflows.map((workflow) => {
            const project = projects.find((entry) => entry.id === workflow.projectId);
            const webhook = workflow.triggers.some((entry) => entry.kind === "webhook");
            return (
              <article className="automation-card" key={workflow.id}>
                <div className="automation-card__head">
                  <div>
                    <h3>{workflow.name}</h3>
                    <p className="faint">
                      {project?.name ?? "Unknown project"} · {workflow.steps.length} steps · every{" "}
                      {workflow.concurrencyCap} at once
                    </p>
                  </div>
                  <Badge variant={workflow.enabled ? "success" : "outline"}>
                    {workflow.enabled ? "Enabled" : "Disabled"}
                  </Badge>
                </div>
                {workflow.description !== "" && <p>{workflow.description}</p>}
                <p className="faint">
                  Last run {workflow.lastRunAt === null ? "never" : whenLabel(workflow.lastRunAt)} ·
                  Next {whenLabel(workflow.nextRunAt)}
                </p>
                <ol className="automation-steps" aria-label={`Steps of ${workflow.name}`}>
                  {workflow.steps.map((step, index) => (
                    <li key={step.id}>
                      <span className="mono">{index + 1}</span>
                      <span>{step.title}</span>
                      <Badge variant="outline">{step.kind}</Badge>
                    </li>
                  ))}
                </ol>
                <div className="automation-card__actions">
                  <Switch
                    id={`workflow-${workflow.id}-enabled`}
                    checked={workflow.enabled}
                    disabled={busyId === workflow.id}
                    label="Enabled"
                    onChange={(enabled) => void saveEnabled(workflow, enabled)}
                  />
                  <Button
                    icon="play"
                    onClick={() => void runNow(workflow)}
                    loading={busyId === workflow.id}
                  >
                    Run now
                  </Button>
                  <Button icon="pencil" onClick={() => setEditing(workflow)}>
                    Edit
                  </Button>
                  {webhook && (
                    <Button icon="copy" onClick={() => void copyWebhook(workflow)}>
                      Copy webhook URL
                    </Button>
                  )}
                  <Button icon="trash" variant="ghost" onClick={() => setDeleting(workflow)}>
                    Delete
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <section className="automation__section">
        <h2>Runs</h2>
        {runs.length === 0 ? (
          <p className="faint">No runs yet.</p>
        ) : (
          <div className="automation__list">
            {runs.slice(0, 20).map((run) => {
              const currentStep = run.stepStates[run.stepIndex];
              const canResume =
                run.status === "paused" ||
                (run.status === "running" && currentStep?.status === "retrying");
              return (
                <article className="automation-card automation-card--run" key={run.id}>
                  <div className="automation-card__head">
                    <div>
                      <h3>{run.workflowName}</h3>
                      <p className="faint">
                        {run.triggerKind} · {relativeAge(run.createdAt, now) ?? "just now"} ago
                      </p>
                    </div>
                    <Badge variant={runStatusTone(run.status)}>{run.status}</Badge>
                  </div>
                  <ol className="automation-steps" aria-label={`Steps of run ${run.id}`}>
                    {run.stepStates.map((step, index) => (
                      <li key={step.stepId} data-status={step.status}>
                        <span className="mono">{index + 1}</span>
                        <span>{step.stepId}</span>
                        <Badge
                          variant={
                            step.status === "completed"
                              ? "success"
                              : step.status === "failed"
                                ? "danger"
                                : step.status === "running" || step.status === "awaiting_human"
                                  ? "accent"
                                  : step.status === "retrying"
                                    ? "warning"
                                    : "outline"
                          }
                        >
                          {stepStatusLabel(step.status)}
                        </Badge>
                        {step.status === "retrying" && (
                          <span className="faint">
                            {step.nextRetryAt !== null
                              ? `Next retry ${whenLabel(step.nextRetryAt)}`
                              : "Retrying"}
                            {step.failure !== null ? ` · ${step.failure.message}` : ""}
                          </span>
                        )}
                        {step.threadId !== null && (
                          <Link
                            className="btn btn--ghost"
                            href={`/t/${encodeURIComponent(step.threadId)}`}
                          >
                            <Icon name="thread" size="sm" />
                            Open thread
                          </Link>
                        )}
                      </li>
                    ))}
                  </ol>
                  {run.failure !== null && (
                    <div className="notice notice--danger" role="alert">
                      <Icon name="alert-triangle" />
                      <p>{run.failure.message}</p>
                    </div>
                  )}
                  {run.stepStates.map((step) =>
                    (step.status === "failed" || step.status === "retrying") &&
                    step.output !== null &&
                    step.output.trim() !== "" ? (
                      <StepOutput key={step.stepId} stepId={step.stepId} output={step.output} />
                    ) : null,
                  )}
                  <div className="automation-card__actions">
                    {canResume && (
                      <Button
                        icon="play"
                        onClick={() => void resume(run)}
                        loading={busyId === run.id}
                      >
                        {currentStep?.status === "retrying" ? "Retry now" : "Resume"}
                      </Button>
                    )}
                    {isRunActive(run) && (
                      <Button
                        icon="stop"
                        variant="ghost"
                        onClick={() => void cancel(run)}
                        loading={busyId === run.id}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {editing !== null && (
        <WorkflowEditorDialog
          workflow={editing === "new" ? null : editing}
          projects={projects}
          providers={providers}
          client={client}
          toast={toast}
          close={() => setEditing(null)}
        />
      )}
      {deleting !== null && (
        <ConfirmActionDialog
          title={`Delete ${deleting.name}?`}
          description="Runs and questions of this workflow are removed too. This cannot be undone."
          confirmLabel="Delete workflow"
          close={() => setDeleting(null)}
          onConfirm={async () => {
            await client.call("workflows.delete", { workflowId: deleting.id });
            toast({ kind: "success", title: "Workflow deleted" });
          }}
        />
      )}
    </div>
  );
}
