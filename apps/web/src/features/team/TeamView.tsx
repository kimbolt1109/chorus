import type { RpcMethod, RpcParams, RpcResult, TeamRun } from "@chorus/core";
import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { Button } from "@/ui/controls/Button";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { FinalGate } from "./Gates";
import { PlanGate } from "./PlanGate";
import { TaskDialog } from "./TaskDialog";
import { TeamBoard } from "./TeamBoard";
import { TeamFeed } from "./TeamFeed";
import { TeamHeader } from "./TeamHeader";
import { TeamRoster } from "./TeamRoster";
import { VerdictPanel } from "./VerdictPanel";
import "./Board.css";
import "./Team.css";

export function TeamView({ runId }: { runId: string }) {
  const { data, status, endReason } = useTeamRun(runId);
  const { data: shell } = useShell();
  const { client } = useRpc();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [completedAction, setCompletedAction] = useState<TeamRun["finalization"]>();

  const providers = shell?.providers ?? [];

  async function act<T>(work: () => Promise<T>, failure: string): Promise<T | undefined> {
    setBusy(true);
    try {
      return await work();
    } catch (error) {
      toast({
        kind: "danger",
        title: failure,
        message: error instanceof Error ? error.message : "Try again.",
      });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const call = <M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> =>
    client.call(method, params);

  if (status === "loading") {
    return (
      <div className="team team--loading" aria-busy="true" aria-label="Loading team run">
        <div className="skeleton" style={{ height: 120 }} />
        <div className="skeleton" style={{ height: 180 }} />
      </div>
    );
  }

  if (data === null) {
    return (
      <EmptyState
        title={endReason === "removed" ? "Team run unavailable" : "Team run"}
        icon="team"
        description={
          endReason === "removed"
            ? "This team run is no longer available."
            : endReason === "error"
              ? "Can't load this team run right now. Retrying…"
              : endReason === "closed"
                ? "The team run connection closed."
                : "The team workspace will appear here."
        }
      />
    );
  }

  const { run, tasks, messages } = data;
  const finalization = run.finalization ?? completedAction;
  const projectName =
    shell?.projects.find((project) => project.id === run.projectId)?.name ?? run.projectId;
  const task = openTask === null ? null : (tasks.find((entry) => entry.id === openTask) ?? null);

  return (
    <div className="team">
      <TeamHeader
        run={run}
        tasks={tasks}
        projectName={projectName}
        providers={providers}
        busy={busy}
        onCancel={async () => {
          const result = await act(
            () => call("teams.cancel", { runId }),
            "Could not cancel the run",
          );
          return result !== undefined;
        }}
      />

      {run.failure && (
        <div className="team__alert">
          <div className="notice notice--danger" role="alert">
            <Icon name="circle-x" />
            <p>{run.failure.message}</p>
            {run.status === "failed" && (
              <Button
                icon="play"
                disabled={busy}
                onClick={() =>
                  void act(() => call("teams.resume", { runId }), "Could not resume the run")
                }
              >
                Resume
              </Button>
            )}
          </div>
        </div>
      )}

      {finalization && (
        <div className="team__alert">
          <div className="notice notice--success" role="status">
            <Icon name="circle-check" />
            {finalization.url !== null ? (
              <a href={finalization.url} target="_blank" rel="noopener noreferrer">
                View pull request
              </a>
            ) : (
              <p>
                {finalization.action === "merge" ? "Changes merged" : "Integration branch kept"}
                {finalization.commit && (
                  <>
                    {" "}
                    at <code className="mono">{finalization.commit.slice(0, 12)}</code>
                  </>
                )}
                .
              </p>
            )}
          </div>
        </div>
      )}

      {run.status === "awaiting_plan_approval" && (
        <PlanGate
          runId={runId}
          plan={run.plan}
          options={run.options}
          tasks={tasks}
          providers={providers}
          busy={busy}
          onApprove={async (editedPlan) => {
            const result = await act(
              () =>
                call("teams.approvePlan", {
                  runId,
                  ...(editedPlan ? { plan: editedPlan } : {}),
                }),
              "Could not approve the plan",
            );
            return result !== undefined;
          }}
          onReject={async (feedback) => {
            const result = await act(
              () => call("teams.rejectPlan", { runId, feedback }),
              "Could not send feedback",
            );
            return result !== undefined;
          }}
          onAssign={async (taskId, assignee) => {
            const result = await act(
              () => call("teams.assign", { runId, taskId, assignee }),
              "Could not reassign the task",
            );
            return result !== undefined;
          }}
          onOpenTask={setOpenTask}
        />
      )}

      {run.status === "awaiting_final_approval" && (
        <FinalGate
          run={run}
          tasks={tasks}
          providers={providers}
          busy={busy}
          onFinish={async (action) => {
            const result = await act(
              () => call("teams.finish", { runId, action }),
              "Could not finish the run",
            );
            if (result !== undefined) setCompletedAction({ action, ...result });
            return result !== undefined;
          }}
          onFeedback={async (text) => {
            const result = await act(
              () => call("teams.feedback", { runId, text }),
              "Could not send feedback",
            );
            return result !== undefined;
          }}
        />
      )}

      {run.status !== "awaiting_plan_approval" && run.status !== "awaiting_final_approval" && (
        <div className="team__body">
          <div className="team__work">
            <TeamBoard
              tasks={tasks}
              providers={providers}
              passScore={run.options.passScore}
              maxReviewRounds={run.options.maxReviewRounds}
              onOpenTask={setOpenTask}
            />
            <VerdictPanel
              tasks={tasks}
              providers={providers}
              passScore={run.options.passScore}
              maxReviewRounds={run.options.maxReviewRounds}
            />
          </div>

          <aside className="team__people" aria-label="Agents and conversation">
            <TeamRoster run={run} tasks={tasks} providers={providers} />
            <TeamFeed
              run={run}
              tasks={tasks}
              messages={messages}
              busy={busy}
              onPost={async (to, text) => {
                const result = await act(
                  () => call("teams.post", { runId, to, text }),
                  "Could not post the message",
                );
                return result !== undefined;
              }}
            />
          </aside>
        </div>
      )}

      {task && (
        <TaskDialog
          task={task}
          run={run}
          providers={providers}
          busy={busy}
          onClose={() => setOpenTask(null)}
          onAssign={async (assignee) => {
            const result = await act(
              () => call("teams.assign", { runId, taskId: task.id, assignee }),
              "Could not reassign the task",
            );
            return result !== undefined;
          }}
          onRetry={async (note) => {
            const result = await act(
              () =>
                call("teams.retryTask", {
                  runId,
                  taskId: task.id,
                  ...(note ? { note } : {}),
                }),
              "Could not retry the task",
            );
            return result !== undefined;
          }}
          onSkip={async () => {
            const result = await act(
              () => call("teams.skipTask", { runId, taskId: task.id }),
              "Could not skip the task",
            );
            return result !== undefined;
          }}
        />
      )}
    </div>
  );
}
