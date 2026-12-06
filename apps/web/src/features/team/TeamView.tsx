import type {
  ModelRef,
  ProviderEntry,
  RpcMethod,
  RpcParams,
  RpcResult,
  TeamMessage,
  TeamRun,
  TeamTask,
} from "@chorus/core";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { Badge } from "@/ui/display/Badge";
import { Button } from "@/ui/controls/Button";
import { Dialog } from "@/ui/overlays/Dialog";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { boardColumns, phases, progress, taskStatusLabel } from "./board";
import { FinalGate, PlanGate } from "./Gates";
import { ColumnHead, Feed, PhaseStepper, Roster, TaskCard } from "./TeamParts";
import "./Team.css";
import "./Team.css";

export function TeamView({ runId }: { runId: string }) {
  const { data, status, endReason } = useTeamRun(runId);
  const { data: shell } = useShell();
  const { client } = useRpc();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ commit: string | null; url: string | null } | null>(
    null,
  );

  const providers = shell?.providers ?? [];

  /** Runs one team action with the busy flag set, reporting failures as a toast. */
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

  const call = <M extends RpcMethod>(method: M, params: RpcParams<M>) =>
    client.call(method, params);

  async function finish(action: "merge" | "pull_request" | "keep_branch") {
    const result = await act(
      () => call("teams.finish", { runId, action }),
      "Could not finish the run",
    );
    if (result !== undefined) setOutcome(result);
  }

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
  const columns = boardColumns(tasks);
  const prog = progress(tasks);
  const task = openTask === null ? null : (tasks.find((entry) => entry.id === openTask) ?? null);
  const finished =
    run.status === "completed" || run.status === "cancelled" || run.status === "failed";

  return (
    <div className="team">
      <header className="run-head">
        <div className="run-head__top">
          <span className={"state state--" + run.status}>
            <span className="state__dot" aria-hidden="true" />
            {RUN_STATUS_LABEL[run.status]}
          </span>
          <span className="spacer" />
          {run.baseBranch && (
            <Badge mono>
              <Icon name="branch" size="sm" /> {run.baseBranch}
            </Badge>
          )}
          {run.integrationBranch && <Badge mono>{run.integrationBranch}</Badge>}
          {!finished && (
            <Button
              variant="ghost"
              icon="x"
              disabled={busy}
              onClick={() =>
                void act(() => call("teams.cancel", { runId }), "Could not cancel the run")
              }
            >
              Cancel run
            </Button>
          )}
        </div>
        <h2 className="run-title">{run.goal}</h2>
        <div className="run-head__progress">
          <PhaseStepper phases={phases(run.status)} />
          <span className="muted num">
            {prog.done} of {prog.total} tasks settled
          </span>
        </div>
      </header>

      {run.status === "awaiting_plan_approval" && (
        <PlanGate
          plan={run.plan}
          busy={busy}
          onApprove={() =>
            void act(() => call("teams.approvePlan", { runId }), "Could not approve the plan")
          }
          onReject={(feedback) =>
            void act(() => call("teams.rejectPlan", { runId, feedback }), "Could not send feedback")
          }
        />
      )}
      {run.status === "awaiting_final_approval" && (
        <FinalGate
          run={run}
          busy={busy}
          outcome={outcome}
          onFinish={(action) => void finish(action)}
          onFeedback={(text) =>
            void act(() => call("teams.feedback", { runId, text }), "Could not send feedback")
          }
        />
      )}
      {run.failure && (
        <div className="notice notice--danger" role="alert">
          <Icon name="circle-x" />
          <p>{run.failure.message}</p>
        </div>
      )}

      <div className="team__body">
        <section className="team__work" aria-label="Task board">
          <div className="board">
            {columns.map((column) => (
              <div className="col" key={column.id} data-column={column.id}>
                <ColumnHead title={column.title} count={column.tasks.length} />
                <div className="col__body">
                  {column.tasks.length === 0 && (
                    <span className="col__empty faint">Nothing here</span>
                  )}
                  {column.tasks.map((entry) => (
                    <TaskCard
                      key={entry.id}
                      task={entry}
                      providers={providers}
                      passScore={run.options.passScore}
                      onOpen={() => setOpenTask(entry.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
        <aside className="team__side" aria-label="Agents and conversation">
          <Roster tasks={tasks} providers={providers} />
          <TeamFeed run={run} messages={messages} busy={busy} act={act} />
        </aside>
      </div>

      {task && (
        <TaskDialog
          task={task}
          run={run}
          providers={providers}
          busy={busy}
          close={() => setOpenTask(null)}
          act={act}
          call={call}
        />
      )}
    </div>
  );
}

const RUN_STATUS_LABEL: Record<TeamRun["status"], string> = {
  planning: "Planning",
  awaiting_plan_approval: "Waiting for your approval",
  running: "Running",
  integrating: "Running integration checks",
  awaiting_final_approval: "Ready for your review",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

type Act = <T>(work: () => Promise<T>, failure: string) => Promise<T | undefined>;
type Call = <M extends RpcMethod>(method: M, params: RpcParams<M>) => Promise<RpcResult<M>>;

/** The conversation plus a small composer for messaging the team. */
function TeamFeed({
  run,
  messages,
  busy,
  act,
}: {
  run: TeamRun;
  messages: readonly TeamMessage[];
  busy: boolean;
  act: Act;
}) {
  const { client } = useRpc();
  const [draft, setDraft] = useState("");
  const scroller = useRefScroller();

  useEffect(() => {
    const element = scroller.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
  }, [messages.length, scroller]);

  async function post(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (text === "") return;
    setDraft("");
    await act(
      () => client.call("teams.post", { runId: run.id, to: "all", text }),
      "Could not post the message",
    );
  }

  return (
    <section className="feed-wrap" aria-label="Conversation">
      <div className="feed-head">
        <h3>Conversation</h3>
      </div>
      <div className="feed-scroll" ref={scroller}>
        <Feed messages={messages} />
      </div>
      {run.status !== "completed" && run.status !== "cancelled" && (
        <form className="feed-compose" onSubmit={(event) => void post(event)}>
          <label className="sr-only" htmlFor="team-message">
            Message the team
          </label>
          <textarea
            id="team-message"
            className="input"
            rows={2}
            placeholder="Message the team"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void post(event);
              }
            }}
          />
          <Button
            type="submit"
            variant="primary"
            icon="arrow-up"
            disabled={busy || draft.trim() === ""}
          >
            Send
          </Button>
        </form>
      )}
    </section>
  );
}

function useRefScroller() {
  return useRef<HTMLDivElement>(null);
}

/** Everything about one task, plus the actions a person can take on it. */
function TaskDialog({
  task,
  run,
  providers,
  busy,
  close,
  act,
  call,
}: {
  task: TeamTask;
  run: TeamRun;
  providers: readonly ProviderEntry[];
  busy: boolean;
  close(): void;
  act: Act;
  call: Call;
}) {
  const [note, setNote] = useState("");
  const [assignee, setAssignee] = useState<ModelRef | null>(task.assignee);
  const canRetry = task.status === "escalated" || task.status === "failed";
  const inFlight = new Set(["running", "in_review", "merging", "judging", "awaiting_judge"]).has(
    task.status,
  );
  const canSkip = task.status !== "merged" && task.status !== "cancelled" && !inFlight;

  return (
    <Dialog
      title={task.planned.title}
      description={`${task.planned.id} · ${taskStatusLabel(task.status)}`}
      onDismiss={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
          {canSkip && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void act(
                  () => call("teams.skipTask", { runId: run.id, taskId: task.id }),
                  "Could not skip the task",
                ).then(close)
              }
            >
              Skip task
            </Button>
          )}
          {canRetry && (
            <Button
              variant="primary"
              icon="refresh"
              disabled={busy}
              onClick={() =>
                void act(
                  () =>
                    call("teams.retryTask", {
                      runId: run.id,
                      taskId: task.id,
                      ...(note.trim() === "" ? {} : { note: note.trim() }),
                    }),
                  "Could not retry the task",
                ).then(close)
              }
            >
              Retry task
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        <p className="task__brief">{task.planned.brief}</p>

        <h4>Acceptance</h4>
        <ul className="task__acceptance">
          {task.planned.acceptance.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>

        {task.escalation && (
          <div className="notice notice--danger" role="alert">
            <Icon name="alert-triangle" />
            <p>{task.escalation}</p>
          </div>
        )}

        {task.result && (
          <>
            <h4>Result</h4>
            <p>{task.result.summary}</p>
            {task.result.filesChanged.length > 0 && (
              <p className="faint mono">Files: {task.result.filesChanged.join(", ")}</p>
            )}
          </>
        )}

        {task.verdicts.length > 0 && <Verdicts task={task} passScore={run.options.passScore} />}

        <h4>Assignee</h4>
        <select
          className="input"
          aria-label="Assignee"
          value={assignee ? assignee.profileId + "|" + assignee.model : ""}
          onChange={(event) => {
            const [profileId, model] = event.target.value.split("|");
            setAssignee(
              profileId !== undefined && model !== undefined ? { profileId, model } : null,
            );
          }}
        >
          <option value="">Unassigned</option>
          {providers.flatMap((entry) =>
            (entry.status?.models ?? []).map((model) => (
              <option
                key={entry.profile.id + "|" + model.id}
                value={entry.profile.id + "|" + model.id}
              >
                {entry.profile.label} · {model.label || model.id}
              </option>
            )),
          )}
        </select>
        <Button
          disabled={busy || sameAssignee(assignee, task.assignee) || assignee === null}
          onClick={() => {
            if (assignee === null) return;
            void act(
              () => call("teams.assign", { runId: run.id, taskId: task.id, assignee }),
              "Could not reassign the task",
            );
          }}
        >
          Assign
        </Button>

        {canRetry && (
          <>
            <label className="field__label" htmlFor="retry-note">
              Note for the agent (optional)
            </label>
            <textarea
              id="retry-note"
              className="input"
              rows={3}
              placeholder="What should it do differently?"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </>
        )}
      </div>
    </Dialog>
  );
}

function Verdicts({ task, passScore }: { task: TeamTask; passScore: number }) {
  return (
    <>
      <h4>Review verdicts</h4>
      <div className="verdicts">
        {task.verdicts.map((verdict) => (
          <div className="verdict" data-decision={verdict.decision} key={verdict.id}>
            <div className="verdict__head">
              <span className="verdict__score num">{verdict.score}</span>
              <span className="scorebar" data-pass={verdict.score >= passScore}>
                <span style={{ width: verdict.score + "%" }} />
                <i style={{ left: passScore + "%" }} />
              </span>
              <span className="spacer" />
              <Badge variant={verdict.decision === "pass" ? "success" : "danger"}>
                {verdict.decision}
              </Badge>
              <span className="faint">round {verdict.round}</span>
            </div>
            <div className="verdict__body">
              <p>{verdict.summary}</p>
              {verdict.issues.length > 0 && (
                <ul className="issues">
                  {verdict.issues.map((issue, index) => (
                    <li className="issue" key={index}>
                      <Badge
                        variant={
                          issue.severity === "blocker"
                            ? "danger"
                            : issue.severity === "major"
                              ? "warning"
                              : undefined
                        }
                      >
                        {issue.severity}
                      </Badge>
                      {issue.file && (
                        <span className="issue__loc mono">
                          {issue.file}
                          {issue.line !== undefined && `:${issue.line}`}
                        </span>
                      )}
                      <span>{issue.description}</span>
                    </li>
                  ))}
                </ul>
              )}
              <span className="faint">{verdict.reviewer.profileId}</span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function sameAssignee(a: ModelRef | null, b: ModelRef | null): boolean {
  if (a === null || b === null) return a === b;
  return a.profileId === b.profileId && a.model === b.model;
}
