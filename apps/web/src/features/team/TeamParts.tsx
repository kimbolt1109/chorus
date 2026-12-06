import type { ProviderEntry, TeamMessage, TeamTask } from "@chorus/core";

import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { latestIssues, latestScore, type PhaseState, taskStatusLabel } from "./board";

/** The run's position: Plan, Build, Integrate, Verify, Finish, with gates marked. */
export function PhaseStepper({ phases }: { phases: PhaseState[] }) {
  return (
    <ol className="phases" aria-label="Run phases">
      {phases.map((phase) => (
        <li className="phase" data-state={phase.state} key={phase.phase}>
          <span className="phase__dot" aria-hidden="true">
            {phase.state === "done" ? (
              <Icon name="check" size="sm" />
            ) : phase.state === "attention" ? (
              <Icon name="alert-triangle" size="sm" />
            ) : null}
          </span>
          <span className="phase__label">{phase.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** A column heading with its task count. */
export function ColumnHead({ title, count }: { title: string; count: number }) {
  return (
    <div className="col__head">
      <span>{title}</span>
      <span className="col__count num">{count}</span>
    </div>
  );
}

const KIND_LABEL: Record<TeamTask["planned"]["kind"], string> = {
  implement: "Implement",
  research: "Research",
  test: "Test",
  docs: "Docs",
};

/** One task on the board: title, status, who is on it, score and what it needs. */
export function TaskCard({
  task,
  providers,
  passScore,
  onOpen,
}: {
  task: TeamTask;
  providers: readonly ProviderEntry[];
  passScore: number;
  onOpen(): void;
}) {
  const score = latestScore(task);
  const issues = latestIssues(task);
  const provider = providers.find((entry) => entry.profile.id === task.assignee?.profileId);
  const needsUser = task.status === "escalated";
  const blockers = issues.filter((issue) => issue.severity === "blocker").length;

  return (
    <button
      type="button"
      className="task"
      data-status={cardTone(task.status)}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <span className="task__top">
        <span className="task__id mono">{task.planned.id}</span>
        <Badge>{KIND_LABEL[task.planned.kind]}</Badge>
        <span className="spacer" />
        <span className={"task__status" + (needsUser ? " task__status--attention" : "")}>
          {needsUser && <Icon name="alert-triangle" size="sm" />}
          {taskStatusLabel(task.status)}
        </span>
      </span>
      <span className="task__title">{task.planned.title}</span>
      <span className="task__foot">
        {provider ? (
          <ProviderBadge {...badgeForProfile(provider.profile)} model={task.assignee?.model} />
        ) : (
          <span className="faint">Unassigned</span>
        )}
        <span className="spacer" />
        {task.planned.difficulty !== "easy" && (
          <Badge
            variant={
              task.planned.difficulty === "hard" || task.planned.difficulty === "hardest"
                ? "warning"
                : undefined
            }
          >
            {task.planned.difficulty}
          </Badge>
        )}
        {score !== null && (
          <span className="scorechip" data-pass={score >= passScore}>
            <span className="num">{score}</span>
          </span>
        )}
        {blockers > 0 && <span className="task__blockers num">!</span>}
      </span>
      {task.escalation && <span className="task__escalation">{task.escalation}</span>}
    </button>
  );
}

function cardTone(status: TeamTask["status"]): string {
  if (status === "merged") return "merged";
  if (status === "running" || status === "merging") return "running";
  if (
    status === "in_review" ||
    status === "awaiting_review" ||
    status === "awaiting_judge" ||
    status === "judging" ||
    status === "reviewed" ||
    status === "passed"
  )
    return "review";
  if (status === "escalated" || status === "failed") return "attention";
  return "pending";
}

/** The strip of agents working on this run, each with a live state glyph. */
export function Roster({
  tasks,
  providers,
}: {
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
}) {
  const active = tasks.filter((task) => task.status === "running" || task.status === "in_review");
  const chips = active.length > 0 ? active : tasks.slice(0, 4);
  return (
    <div className="roster" aria-label="Agents">
      <div className="roster__head">
        <span>Agents</span>
        <span className="faint num">{active.length} active</span>
      </div>
      <div className="roster__strip">
        {chips.map((task) => {
          const provider = providers.find((entry) => entry.profile.id === task.assignee?.profileId);
          const running = task.status === "running";
          return (
            <span
              className="agent-chip"
              key={task.id}
              title={`${task.planned.title}: ${taskStatusLabel(task.status)}`}
            >
              {provider && (
                <ProviderBadge provider={badgeForProfile(provider.profile).provider} markOnly />
              )}
              <span className="agent-chip__state" data-running={running} aria-hidden="true" />
              <span className="agent-chip__name truncate">{task.planned.id}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** The team's conversation: agent, system and user messages in order. */
export function Feed({ messages }: { messages: readonly TeamMessage[] }) {
  return (
    <div className="feed" role="log" aria-label="Team conversation" aria-live="polite">
      {messages.length === 0 && (
        <p className="faint feed__empty">No messages yet. Agents talk here as they work.</p>
      )}
      {messages.map((message) => (
        <FeedMessage key={message.id} message={message} />
      ))}
    </div>
  );
}

function FeedMessage({ message }: { message: TeamMessage }) {
  const fromUser = message.from.role === "user";
  const fromSystem = message.from.role === "system";
  return (
    <div className={"fm" + (fromUser ? " fm--user" : fromSystem ? " fm--system" : "")}>
      <div className="fm__head">
        {fromSystem ? (
          <Icon name="info" size="sm" />
        ) : fromUser ? (
          <Icon name="user" size="sm" />
        ) : (
          <span className="fm__avatar" aria-hidden="true">
            {message.from.label.slice(0, 2)}
          </span>
        )}
        <span className="fm__name">{message.from.label}</span>
        {message.to !== "all" && (
          <span className="fm__to">
            <Icon name="corner-down-right" size="sm" />{" "}
            {message.to === "user" ? "you" : shortId(message.to)}
          </span>
        )}
        <span className="spacer" />
        <span className="fm__time num">{timeOf(message.at)}</span>
      </div>
      <div className="fm__text">{message.text}</div>
    </div>
  );
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + "…" : id;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
