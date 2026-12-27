import { isParkedLong, type Difficulty, type ProviderEntry, type TeamTask } from "@chorus/core";
import { useState } from "react";

import { Badge } from "@/ui/display/Badge";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import {
  boardColumns,
  groupTasksByAgent,
  latestReview,
  taskStatusLabel,
  type ColumnId,
} from "./board";
import { TaskDag } from "./TaskDag";
import { taskWait } from "./taskWaits";

export type TaskViewMode = "status" | "agent" | "graph";

const DIFFICULTY_META: Record<Difficulty, { level: 1 | 2 | 3 | 4; label: string }> = {
  easy: { level: 1, label: "Easy" },
  medium: { level: 2, label: "Medium" },
  hard: { level: 3, label: "Hard" },
  hardest: { level: 4, label: "Hardest" },
};

/** Tasks section with By status | By agent | Graph switcher and readable cards. */
export function TeamBoard({
  tasks,
  providers,
  passScore,
  maxReviewRounds,
  onOpenTask,
}: {
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
  passScore: number;
  maxReviewRounds: number;
  onOpenTask(taskId: string): void;
}) {
  const [mode, setMode] = useState<TaskViewMode>("status");
  const columns = boardColumns(tasks);
  const agentGroups = groupTasksByAgent(tasks, providers);

  return (
    <section className="tasks-section" aria-labelledby="team-tasks-heading">
      <div className="section-head">
        <h3 id="team-tasks-heading">Tasks</h3>
        <span className="faint num">{tasks.length} total</span>
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Task grouping">
          <button type="button" aria-pressed={mode === "status"} onClick={() => setMode("status")}>
            By status
          </button>
          <button type="button" aria-pressed={mode === "agent"} onClick={() => setMode("agent")}>
            By agent
          </button>
          <button type="button" aria-pressed={mode === "graph"} onClick={() => setMode("graph")}>
            Graph
          </button>
        </div>
      </div>

      {mode === "status" && (
        <div className="board-scroll">
          <div className="board" role="region" aria-label="Tasks by status">
            {columns.map((column) => (
              <div className="col" key={column.id} data-column={column.id}>
                <ColumnHead id={column.id} title={column.title} count={column.tasks.length} />
                <div className="col__body">
                  {column.tasks.length === 0 && (
                    <span className="col__empty faint">Nothing here</span>
                  )}
                  {column.tasks.map((entry) => (
                    <TaskCard
                      key={entry.id}
                      task={entry}
                      providers={providers}
                      passScore={passScore}
                      maxReviewRounds={maxReviewRounds}
                      onOpen={() => onOpenTask(entry.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {mode === "agent" && (
        <div className="board-scroll">
          <div className="board board--agents" role="region" aria-label="Tasks by agent">
            {agentGroups.length === 0 ? (
              <p className="col__empty faint">No tasks scheduled yet.</p>
            ) : (
              agentGroups.map((group) => {
                const provider =
                  group.profileId === null
                    ? undefined
                    : providers.find((entry) => entry.profile.id === group.profileId);
                return (
                  <div className="col" key={group.key}>
                    <div className="col__head">
                      {provider ? (
                        <ProviderBadge
                          {...badgeForProfile(provider.profile)}
                          model={group.model ?? undefined}
                          quiet
                        />
                      ) : (
                        <span>{group.label}</span>
                      )}
                      <span className="col__count num">{group.tasks.length}</span>
                    </div>
                    <div className="col__body">
                      {group.tasks.map((entry) => (
                        <TaskCard
                          key={entry.id}
                          task={entry}
                          providers={providers}
                          passScore={passScore}
                          maxReviewRounds={maxReviewRounds}
                          onOpen={() => onOpenTask(entry.id)}
                        />
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {mode === "graph" && <TaskDag tasks={tasks} providers={providers} onOpenTask={onOpenTask} />}
    </section>
  );
}

function ColumnHead({ id, title, count }: { id: ColumnId; title: string; count: number }) {
  return (
    <div className="col__head">
      {id === "working" ? (
        <span className="eq" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : id === "done" ? (
        <Icon name="circle-check" size="sm" className="col__icon--done" />
      ) : id === "review" ? (
        <Icon name="shield" size="sm" />
      ) : (
        <Icon name="clock" size="sm" />
      )}
      <span>{title}</span>
      <span className="col__count num">{count}</span>
    </div>
  );
}

/** Visual 4-bar difficulty indicator with accessible text. */
export function DifficultyMeter({
  difficulty,
  compact = false,
}: {
  difficulty: Difficulty;
  compact?: boolean;
}) {
  const meta = DIFFICULTY_META[difficulty];
  return (
    <span className="level" data-level={meta.level} title={`Difficulty: ${meta.label}`}>
      <span className="level__bars" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className={compact ? "sr-only" : undefined}>{meta.label}</span>
    </span>
  );
}

/** One task card on the board: ID, difficulty, topology, title, assignee, verdicts, blockers. */
export function TaskCard({
  task,
  providers,
  passScore,
  maxReviewRounds,
  onOpen,
}: {
  task: TeamTask;
  providers: readonly ProviderEntry[];
  passScore: number;
  maxReviewRounds: number;
  onOpen(): void;
}) {
  const review = latestReview(task);
  const provider = providers.find((entry) => entry.profile.id === task.assignee?.profileId);
  const needsUser =
    task.status === "escalated" || task.status === "failed" || isParkedLong(task, Date.now());
  const wait = taskWait(task, providers, Date.now());
  const blockers = review.issues.filter((issue) => issue.severity === "blocker").length;
  const topologyLabel =
    task.planned.topology === "best_of_n"
      ? `best of ${task.planned.n ?? 2}`
      : task.planned.topology === "debate"
        ? "debate"
        : task.planned.topology === "pipeline"
          ? `pipeline · ${task.planned.stages?.length ?? 0}`
          : null;

  const footStatus =
    task.status === "pending" && task.planned.dependsOn.length > 0
      ? `After ${task.planned.dependsOn.join(", ")}`
      : review.verdicts.length > 0 && task.status === "merged"
        ? review.verdicts.map((v) => v.score).join(" and ")
        : taskStatusLabel(task.status);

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
        {topologyLabel && <Badge variant="outline">{topologyLabel}</Badge>}
        {task.status === "in_review" && task.reviewRound > 0 && (
          <Badge variant="warning">
            Round {task.reviewRound} of {maxReviewRounds}
          </Badge>
        )}
        <span className="spacer" />
        <DifficultyMeter difficulty={task.planned.difficulty} />
      </span>

      <span className="task__title">{task.planned.title}</span>

      <span className="task__foot">
        {provider ? (
          <ProviderBadge
            {...badgeForProfile(provider.profile)}
            model={task.assignee?.model}
            quiet
          />
        ) : (
          <span className="faint">Unassigned</span>
        )}
        <span className="spacer" />
        <span className={"task__status" + (needsUser ? " task__status--attention" : "")}>
          {needsUser && <Icon name="alert-triangle" size="sm" />}
          {task.status === "merged" && <Icon name="check" size="sm" className="task__check" />}
          <span className={review.verdicts.length > 0 && task.status === "merged" ? "num" : ""}>
            {footStatus}
          </span>
        </span>
      </span>

      {(review.score !== null || blockers > 0) && (
        <span className="task__meta">
          {review.score !== null && (
            <span className="scorechip" data-pass={review.score >= passScore}>
              <span className="num">{review.score}</span>
              <span className="sr-only"> out of 100</span>
            </span>
          )}
          {blockers > 0 && (
            <Badge variant="danger">
              <span aria-label={`${blockers} ${blockers === 1 ? "blocker" : "blockers"}`}>
                {blockers} {blockers === 1 ? "blocker" : "blockers"}
              </span>
            </Badge>
          )}
        </span>
      )}

      {task.escalation && <span className="task__escalation">{task.escalation}</span>}
      {wait !== null && <span className="task__wait">{wait}</span>}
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
  ) {
    return "review";
  }
  if (status === "escalated" || status === "failed") return "attention";
  return "pending";
}
