import type { Project, ProviderEntry, ScheduleDelivery, ScheduledTask, Thread } from "@chorus/core";
import { useEffect, useState } from "react";

import { Link } from "@/features/routing/Link";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Switch } from "@/ui/controls/Switch";
import { Badge } from "@/ui/display/Badge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { ConfirmActionDialog } from "./ConfirmActionDialog";
import {
  deliveryStatusTone,
  destinationLabel,
  lastRunFailure,
  scheduleSummary,
  whenLabel,
} from "./automationModel";
import { ScheduleEditorDialog } from "./ScheduleEditorDialog";

type Notify = ReturnType<typeof useToast>;

export function SchedulesTab({
  schedules,
  deliveries,
  threads,
  projects,
  providers,
  client,
  toast,
}: {
  schedules: readonly ScheduledTask[];
  deliveries: readonly ScheduleDelivery[];
  threads: readonly Thread[];
  projects: readonly Project[];
  providers: readonly ProviderEntry[];
  client: RpcClient;
  toast: Notify;
}) {
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function saveEnabled(task: ScheduledTask, enabled: boolean): Promise<void> {
    setBusyId(task.id);
    try {
      await client.call("schedules.save", { task: { ...task, enabled } });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not update the scheduled task",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function runNow(task: ScheduledTask): Promise<void> {
    setBusyId(task.id);
    try {
      const delivery = await client.call("schedules.runNow", { taskId: task.id });
      toast({
        kind:
          delivery.status === "failed"
            ? "danger"
            : delivery.status === "skipped" || delivery.status === "coalesced"
              ? "warning"
              : "success",
        title: `Run ${delivery.status}`,
        message: delivery.note ?? delivery.threadId ?? undefined,
      });
    } catch (cause) {
      toast({
        kind: "danger",
        title: "Could not run the scheduled task",
        message: cause instanceof Error ? cause.message : "Try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function copyWebhook(task: ScheduledTask): Promise<void> {
    if (task.schedule.kind !== "webhook") return;
    const url = `${location.origin}/api/hooks/${task.schedule.token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast({ kind: "success", title: "Webhook URL copied", message: url });
    } catch {
      toast({ kind: "warning", title: "Could not copy the URL", message: url });
    }
  }

  return (
    <div className="automation__panel">
      <div className="automation__toolbar">
        <div>
          <h2>Scheduled tasks</h2>
          <p className="faint">
            Timer runs while Uriel is open, and catches up once after a restart.
          </p>
        </div>
        <Button icon="plus" variant="primary" onClick={() => setEditing("new")}>
          New scheduled task
        </Button>
      </div>
      {schedules.length === 0 ? (
        <EmptyState
          title="No scheduled tasks yet"
          description="Schedule a prompt on an interval, at a daily time, or from a local webhook."
          icon="clock"
        />
      ) : (
        <div className="automation__list">
          {schedules.map((task) => {
            const project = projects.find((entry) => entry.id === task.projectId);
            const isExpanded = expanded === task.id;
            const failure = lastRunFailure(task.id, deliveries, threads);
            return (
              <article className="automation-card" key={task.id}>
                <div className="automation-card__head">
                  <div>
                    <h3>{task.name}</h3>
                    <p className="faint">
                      {project?.name ?? "Unknown project"} · {scheduleSummary(task.schedule)}
                    </p>
                  </div>
                  <div className="automation-card__badges">
                    <Badge variant="outline">{destinationLabel(task.destination)}</Badge>
                    <Badge variant={task.enabled ? "success" : "outline"}>
                      {task.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </div>
                </div>
                <p className="faint">
                  Last run {task.lastRunAt === null ? "never" : whenLabel(task.lastRunAt)} · Next{" "}
                  {whenLabel(task.nextRunAt)}
                </p>
                {failure !== null && (
                  <div className="notice notice--danger">
                    <Icon name="alert-triangle" />
                    <p>Last run failed: {failure.message}</p>
                    {failure.threadId !== null && (
                      <Link href={`/t/${encodeURIComponent(failure.threadId)}`}>Open thread</Link>
                    )}
                  </div>
                )}
                <div className="automation-card__actions">
                  <Switch
                    id={`schedule-${task.id}-enabled`}
                    checked={task.enabled}
                    disabled={busyId === task.id}
                    label="Enabled"
                    onChange={(enabled) => void saveEnabled(task, enabled)}
                  />
                  <Button
                    icon="play"
                    onClick={() => void runNow(task)}
                    loading={busyId === task.id}
                  >
                    Run now
                  </Button>
                  <Button icon="pencil" onClick={() => setEditing(task)}>
                    Edit
                  </Button>
                  {task.schedule.kind === "webhook" && (
                    <Button icon="copy" onClick={() => void copyWebhook(task)}>
                      Copy webhook URL
                    </Button>
                  )}
                  <Button
                    icon="list"
                    aria-expanded={isExpanded}
                    onClick={() => setExpanded(isExpanded ? null : task.id)}
                  >
                    Deliveries
                  </Button>
                  <Button icon="trash" variant="ghost" onClick={() => setDeleting(task)}>
                    Delete
                  </Button>
                </div>
                {isExpanded && (
                  <DeliveriesLog
                    taskId={task.id}
                    liveDeliveries={deliveries}
                    limit={20}
                    client={client}
                  />
                )}
              </article>
            );
          })}
        </div>
      )}

      {editing !== null && (
        <ScheduleEditorDialog
          task={editing === "new" ? null : editing}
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
          description="Its delivery log is removed too. New runs stop immediately."
          confirmLabel="Delete scheduled task"
          close={() => setDeleting(null)}
          onConfirm={async () => {
            await client.call("schedules.delete", { taskId: deleting.id });
            toast({ kind: "success", title: "Scheduled task deleted" });
          }}
        />
      )}
    </div>
  );
}

function DeliveriesLog({
  taskId,
  liveDeliveries,
  limit,
  client,
}: {
  taskId: string;
  liveDeliveries: readonly ScheduleDelivery[];
  limit: number;
  client: RpcClient;
}) {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; rows: ScheduleDelivery[] }
    | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void client
      .call("schedules.deliveries", { taskId, limit })
      .then((rows) => {
        if (!cancelled) setState({ status: "ready", rows });
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: cause instanceof Error ? cause.message : "Could not load deliveries.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, taskId, limit]);

  if (state.status === "loading") return <p className="faint">Loading deliveries…</p>;
  if (state.status === "error") {
    return (
      <p className="field__error" role="alert">
        {state.message}
      </p>
    );
  }
  const byId = new Map<string, ScheduleDelivery>();
  for (const row of state.rows) byId.set(row.id, row);
  for (const row of liveDeliveries) {
    if (row.taskId === taskId) byId.set(row.id, row);
  }
  const merged = [...byId.values()]
    .sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0))
    .slice(0, limit);
  if (merged.length === 0) return <p className="faint">No deliveries yet.</p>;
  return (
    <table className="automation-table">
      <caption className="sr-only">Schedule deliveries</caption>
      <thead>
        <tr>
          <th scope="col">Trigger</th>
          <th scope="col">Status</th>
          <th scope="col">At</th>
          <th scope="col">Thread</th>
        </tr>
      </thead>
      <tbody>
        {merged.map((delivery) => (
          <tr key={delivery.id}>
            <td>{delivery.triggerKind}</td>
            <td>
              <Badge variant={deliveryStatusTone(delivery.status)}>{delivery.status}</Badge>
            </td>
            <td>{whenLabel(delivery.at)}</td>
            <td>
              {delivery.threadId === null ? (
                (delivery.note ?? "—")
              ) : (
                <>
                  <Link href={`/t/${encodeURIComponent(delivery.threadId)}`}>Open thread</Link>
                  {delivery.note !== null && <span className="faint"> · {delivery.note}</span>}
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
