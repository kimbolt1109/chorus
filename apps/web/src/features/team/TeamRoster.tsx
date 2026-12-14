import type { ModelRef, ProviderEntry, TeamRun, TeamTask } from "@chorus/core";
import { useMemo, useState } from "react";

import { describeOpencodeModel } from "@/features/models/modelSelectionDisplay";
import { Link } from "@/features/routing/Link";
import { Button } from "@/ui/controls/Button";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { taskStatusLabel } from "./board";

interface AgentEntry {
  key: string;
  role: string;
  taskLabel: string | null;
  ref: ModelRef | null;
  threadId: string | null;
  state: "working" | "done" | "attention" | "idle";
  stateText: string;
}

function buildAgentEntries(run: TeamRun, tasks: readonly TeamTask[]): AgentEntry[] {
  const entries: AgentEntry[] = [];
  const conductorWorking = run.status === "planning" || run.status === "integrating";
  const conductorDone = run.status === "completed";
  entries.push({
    key: "conductor",
    role: "Conductor",
    taskLabel: null,
    ref: run.options.conductor,
    threadId: run.conductorThreadId,
    state: conductorWorking ? "working" : conductorDone ? "done" : "idle",
    stateText:
      run.status === "planning"
        ? "Planning"
        : run.status === "integrating"
          ? "Integrating"
          : run.status === "completed"
            ? "Done"
            : "Idle",
  });

  const seenReviewThreads = new Set<string>();
  for (const task of tasks) {
    const workerThreads =
      task.workerThreadIds.length > 0
        ? task.workerThreadIds
        : task.activeThreadId !== null
          ? [task.activeThreadId]
          : [];

    const taskState: AgentEntry["state"] =
      task.status === "running" || task.status === "merging"
        ? "working"
        : task.status === "merged" || task.status === "passed"
          ? "done"
          : task.status === "escalated" || task.status === "failed"
            ? "attention"
            : "idle";

    if (workerThreads.length > 0) {
      workerThreads.forEach((threadId, idx) => {
        const suffix = workerThreads.length > 1 ? ` ${String.fromCharCode(65 + idx)}` : "";
        entries.push({
          key: `worker-${task.id}-${threadId}`,
          role: `Worker${suffix}`,
          taskLabel: task.planned.id,
          ref: task.assignee,
          threadId,
          state: taskState,
          stateText: `${task.planned.id} ${taskStatusLabel(task.status).toLowerCase()}`,
        });
      });
    } else if (task.assignee !== null) {
      entries.push({
        key: `worker-${task.id}`,
        role: "Worker",
        taskLabel: task.planned.id,
        ref: task.assignee,
        threadId: null,
        state: taskState,
        stateText: `${task.planned.id} ${taskStatusLabel(task.status).toLowerCase()}`,
      });
    }

    for (const verdict of task.verdicts) {
      if (seenReviewThreads.has(verdict.threadId)) continue;
      seenReviewThreads.add(verdict.threadId);
      entries.push({
        key: `reviewer-${verdict.threadId}`,
        role: "Reviewer",
        taskLabel: task.planned.id,
        ref: verdict.reviewer,
        threadId: verdict.threadId,
        state: verdict.decision === "pass" ? "done" : "attention",
        stateText: `${task.planned.id} ${verdict.decision} ${verdict.score}`,
      });
    }
  }

  return entries;
}

/** Expandable agents roster: interactive chip strip + Details drawer with live thread links. */
export function TeamRoster({
  run,
  tasks,
  providers,
}: {
  run: TeamRun;
  tasks: readonly TeamTask[];
  providers: readonly ProviderEntry[];
}) {
  const [expanded, setExpanded] = useState(false);
  const agents = useMemo(() => buildAgentEntries(run, tasks), [run, tasks]);
  const workingCount = agents.filter((agent) => agent.state === "working").length;
  const roster = agents.map((agent) => {
    const { ref } = agent;
    const provider = providers.find((entry) => entry.profile.id === ref?.profileId);
    const model = ref === null ? null : (describeOpencodeModel(ref, provider)?.label ?? ref.model);
    return { agent, provider, model };
  });

  return (
    <section className="roster" aria-labelledby="team-roster-heading">
      <div className="roster__head">
        <h3 id="team-roster-heading">Agents</h3>
        <span className="faint num">
          {workingCount} of {agents.length} working
        </span>
        <span className="spacer" />
        <Button
          variant="ghost"
          className="roster__toggle"
          aria-expanded={expanded}
          aria-controls="team-roster-list"
          onClick={() => setExpanded((open) => !open)}
        >
          Details
          <Icon name="chevron-down" size="sm" />
        </Button>
      </div>

      {!expanded && (
        <div className="roster__strip">
          {roster.map(({ agent, provider, model }) => {
            const providerName = provider?.profile.label ?? agent.ref?.profileId ?? "Unassigned";
            const chipLabel = `${agent.role}${agent.taskLabel ? ` on ${agent.taskLabel}` : ""}, ${providerName}${model === null ? "" : ` ${model}`}, ${agent.stateText}`;
            return (
              <button
                type="button"
                className="agent-chip"
                key={agent.key}
                aria-label={chipLabel}
                title={chipLabel}
                onClick={() => setExpanded(true)}
              >
                {provider ? (
                  <ProviderBadge
                    provider={badgeForProfile(provider.profile).provider}
                    label={provider.profile.label}
                    markOnly
                  />
                ) : (
                  <Icon name="user" size="sm" />
                )}
                <span className={"agent-chip__state agent-chip__state--" + agent.state}>
                  {agent.state === "working" ? (
                    <span className="eq" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : agent.state === "done" ? (
                    <Icon name="check" size="sm" />
                  ) : agent.state === "attention" ? (
                    <Icon name="alert-triangle" size="sm" />
                  ) : (
                    <Icon name="clock" size="sm" />
                  )}
                  <span className="sr-only">{agent.stateText}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {expanded && (
        <ul className="roster__list" id="team-roster-list" aria-label="Run agents">
          {roster.map(({ agent, provider, model }) => {
            return (
              <li className="agent" key={agent.key}>
                {provider ? (
                  <ProviderBadge
                    provider={badgeForProfile(provider.profile).provider}
                    label={provider.profile.label}
                    markOnly
                  />
                ) : (
                  <Icon name="user" size="sm" />
                )}
                <div className="agent__info">
                  <div className="agent__name">
                    <span>{agent.role}</span>
                    {agent.taskLabel && <span className="mono faint">{agent.taskLabel}</span>}
                    {model !== null && <span className="agent__model">{model}</span>}
                  </div>
                  <div className="agent__state">{agent.stateText}</div>
                </div>
                {agent.threadId !== null && (
                  <Link className="agent__link" href={`/t/${encodeURIComponent(agent.threadId)}`}>
                    Open thread
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
